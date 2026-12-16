import { z } from "zod";
import { serverNow } from "./server-clock";
import { apiOrigin } from "./api-origin";
import { localeSchema, sessionSchema, type Locale, type Session } from "./contracts";

const idSchema = z.string().uuid();
const textSchema = z.string().refine((text) => {
  const length = Array.from(text).length;
  return length >= 1 && length <= 1000;
});
const base = { v: z.literal(1), id: idSchema, sessionId: idSchema };
const statePayload = z.object({ session: sessionSchema }).strict();
const serverEventSchema = z.discriminatedUnion("type", [
  z.object({
    ...base,
    type: z.literal("session.ready"),
    payload: z.object({
      session: sessionSchema,
      role: z.literal("operator"),
      heartbeatIntervalMs: z.literal(20000),
      maxMessageBytes: z.literal(49152),
    }).strict(),
  }).strict(),
  z.object({
    ...base,
    type: z.literal("session.resume.result"),
    payload: z.object({ status: z.enum(["ok", "gap"]) }).strict(),
  }).strict(),
  z.object({ ...base, type: z.literal("session.state"), payload: statePayload }).strict(),
  z.object({
    ...base,
    type: z.literal("translation.result"),
    payload: z.object({
      windowId: idSchema,
      seq: z.number().int().min(0).max(2147483647),
      status: z.enum(["translated", "uncertain", "no_hands"]),
      locale: localeSchema,
      text: textSchema.nullable(),
      glosses: z.array(z.string().max(64)).max(16),
      confidence: z.number().min(0).max(1).nullable(),
      reason: z.enum(["low_confidence", "out_of_scope"]).nullable(),
      modelVersion: z.string().min(1).max(64).nullable(),
    }).strict(),
  }).strict(),
  z.object({
    ...base,
    type: z.literal("operator.message"),
    payload: z.object({
      messageId: idSchema,
      source: z.enum(["typed", "stt", "quick_phrase"]),
      phase: z.enum(["interim", "final"]),
      locale: localeSchema,
      text: textSchema,
      phraseId: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/).nullable(),
      sourceLocale: localeSchema,
      sourceText: textSchema,
      languageFallback: z.boolean(),
    }).strict(),
  }).strict(),
  z.object({
    ...base,
    type: z.literal("event.ack"),
    payload: z.object({ eventId: idSchema, status: z.enum(["accepted", "duplicate"]) }).strict(),
  }).strict(),
  z.object({
    ...base,
    type: z.literal("error"),
    payload: z.object({
      code: z.enum([
        "INVALID_MESSAGE", "FORBIDDEN_EVENT", "CONFLICT", "BACKPRESSURE",
        "TEMPORARY_UNAVAILABLE", "SESSION_ENDED",
      ]),
      message: z.string().max(300),
      eventId: idSchema.nullable(),
      retryable: z.boolean(),
    }).strict(),
  }).strict(),
]);

type ServerEvent = z.infer<typeof serverEventSchema>;
type MessageSource = "typed" | "stt";
type OutgoingPayload =
  | { type: "session.resume"; payload: { afterEventId: string | null } }
  | { type: "event.ack"; payload: { eventId: string; status: "accepted" | "duplicate" } }
  | { type: "session.locale.update"; payload: { locale: Locale } }
  | {
    type: "operator.message";
    payload: {
      messageId: string;
      locale: Locale;
      phase: "final";
    } & (
      | { source: MessageSource; text: string; phraseId: null }
      | { source: "quick_phrase"; text: null; phraseId: string }
    );
  };
type OutgoingEvent = OutgoingPayload & { v: 1; id: string; sessionId: string };
type Timer = ReturnType<typeof setTimeout>;

export type StreamStatus = "connecting" | "ready" | "reconnecting" | "stopped";

export interface StreamMessage {
  id: string;
  kind: "client" | "operator";
  locale: Locale;
  text: string;
  languageFallback?: boolean;
}

interface StreamOptions {
  issueTicket: (sessionId: string, forceRefresh?: boolean) => Promise<{ ticket: string; expiresAt: string }>;
  readSession: (sessionId: string) => Promise<Session>;
  onSession: (session: Session) => void;
  onStatus: (status: StreamStatus) => void;
  onMessage: (message: StreamMessage) => void;
  onNotice: (notice: string) => void;
  onRecognitionNotice?: (notice: string) => void;
  onLocaleRejected?: (locale: Locale) => void;
  isAuthError?: (error: unknown) => boolean;
}

const httpFailure = z.object({ status: z.number(), retryAfterMs: z.number().optional() });
const sessionEnded = (session: Session) => session.status === "closed" || session.status === "expired";

export class SessionStream {
  private started = false;
  private stopped = false;
  private socket: WebSocket | undefined;
  private handshake: "ready" | "resume" | "state" | "live" = "ready";
  private cursor: string | null = null;
  private readonly seen = new Set<string>();
  private readonly pending: { event: OutgoingEvent; retries: number }[] = [];
  private reconnects = 0;
  private refresh = false;
  private terminalRead = 0;
  private reconnectTimer: Timer | undefined;
  private expiryTimer: Timer | undefined;
  private responseTimer: Timer | undefined;

  constructor(private session: Session, private readonly options: StreamOptions) {}

  start() {
    if (this.started || this.stopped) return;
    this.started = true;
    if (sessionEnded(this.session) || this.expireIfDue()) {
      this.stop();
      return;
    }
    this.scheduleExpiry();
    this.options.onStatus("connecting");
    void this.connect();
  }

  stop() {
    this.terminalRead++;
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.expiryTimer);
    clearTimeout(this.responseTimer);
    const socket = this.socket;
    this.socket = undefined;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    this.pending.length = 0;
    this.options.onStatus("stopped");
  }

  updateLocale(locale: Locale) {
    return this.enqueue({ type: "session.locale.update", payload: { locale } });
  }

  sendMessage(text: string, source: MessageSource, locale: Locale) {
    const parsed = textSchema.safeParse(text.trim());
    if (!parsed.success || this.session.status !== "active") return false;
    return this.enqueue({
      type: "operator.message",
      payload: { messageId: crypto.randomUUID(), phase: "final", locale, source, text: parsed.data, phraseId: null },
    });
  }

  sendPhrase(phraseId: string, locale: Locale) {
    if (this.session.status !== "active") return false;
    return this.enqueue({
      type: "operator.message",
      payload: { messageId: crypto.randomUUID(), phase: "final", locale, source: "quick_phrase", text: null, phraseId },
    });
  }

  private scheduleExpiry() {
    this.expiryTimer = setTimeout(() => {
      if (!this.stopped && !this.expireIfDue()) this.scheduleExpiry();
    }, Math.max(1, Math.ceil(Date.parse(this.session.expiresAt) - serverNow())));
  }

  private expireIfDue() {
    if (this.stopped || serverNow() < Date.parse(this.session.expiresAt)) return false;
    this.applyState({ ...this.session, status: "expired", endedAt: this.session.expiresAt });
    return true;
  }

  private async connect() {
    if (this.stopped || this.expireIfDue()) return;
    try {
      const { ticket } = await this.options.issueTicket(this.session.id, this.refresh);
      if (this.stopped) return;
      this.refresh = false;
      const url = new URL(`/v1/sessions/${this.session.id}/stream`, apiOrigin ?? location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("ticket", ticket);
      const socket = new WebSocket(url, "echosign.v1");
      this.socket = socket;
      this.handshake = "ready";
      this.responseTimer = setTimeout(() => socket.close(), 10000);
      socket.onmessage = (message: MessageEvent<unknown>) => {
        if (this.socket === socket && typeof message.data === "string") this.receive(message.data);
      };
      socket.onclose = ({ code }) => {
        if (this.socket === socket) void this.disconnected(code);
      };
    } catch (error) {
      if (this.stopped) return;
      const failure = httpFailure.safeParse(error);
      if (this.options.isAuthError?.(error) || (failure.success && [401, 403].includes(failure.data.status))) {
        this.options.onNotice("Не удалось восстановить вход. Войдите снова.");
        this.stop();
      } else if (failure.success && [404, 409].includes(failure.data.status)) {
        await this.checkTerminalState();
      } else {
        this.reconnect(failure.success ? failure.data.retryAfterMs : undefined);
      }
    }
  }

  private async disconnected(code: number) {
    this.socket = undefined;
    clearTimeout(this.responseTimer);
    this.responseTimer = undefined;
    if (code === 4001) {
      await this.checkTerminalState();
      return;
    }
    if (code === 4003) {
      this.options.onNotice("Эта сессия открыта в другой вкладке.");
      this.stop();
      return;
    }
    if (code === 1006 && this.handshake !== "live" && !this.expireIfDue()) {
      this.options.onStatus("reconnecting");
      try {
        const session = await this.options.readSession(this.session.id);
        if (this.stopped) return;
        this.applyState(session);
      } catch (error) {
        if (this.stopped) return;
        const failure = httpFailure.safeParse(error);
        if (this.options.isAuthError?.(error) || (failure.success && failure.data.status === 401)) {
          this.options.onNotice("Не удалось восстановить вход. Войдите снова.");
          this.stop();
          return;
        }
        if (failure.success && failure.data.status === 404) {
          this.options.onNotice("Канал недоступен. Закройте сессию и создайте новую.");
          this.stop();
          return;
        }
      }
    }
    this.refresh = code === 4002;
    this.reconnect();
  }

  private async checkTerminalState() {
    if (this.stopped) return;
    this.stop();
    const read = this.terminalRead;
    try {
      const session = await this.options.readSession(this.session.id);
      if (read !== this.terminalRead) return;
      this.options.onSession(session);
      if (!sessionEnded(session)) this.options.onNotice("Канал недоступен. Закройте сессию и создайте новую.");
    } catch {
      if (read === this.terminalRead) this.options.onNotice("Статус сессии недоступен.");
    }
  }

  private reconnect(retryAfterMs = 0) {
    if (this.stopped || this.expireIfDue()) return;
    this.options.onStatus("reconnecting");
    const backoff = 500 * 2 ** Math.min(this.reconnects++, 4);
    const delay = Math.min(8000, backoff * (0.9 + Math.random() * 0.2));
    this.reconnectTimer = setTimeout(() => void this.connect(), Math.max(delay, retryAfterMs));
  }

  private event(data: OutgoingPayload): OutgoingEvent {
    return { v: 1, id: crypto.randomUUID(), sessionId: this.session.id, ...data };
  }

  private transmit(event: OutgoingEvent) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(event));
    return true;
  }

  private enqueue(data: OutgoingPayload) {
    if (this.handshake !== "live" || this.socket?.readyState !== WebSocket.OPEN) return false;
    if (this.pending.length >= 32) {
      this.options.onNotice("Дождитесь отправки предыдущих сообщений и повторите.");
      return false;
    }
    this.pending.push({ event: this.event(data), retries: 0 });
    this.flush();
    return true;
  }

  private flush() {
    if (this.handshake !== "live" || this.responseTimer !== undefined) return;
    let next = this.pending[0];
    while (next?.event.type === "operator.message" && next.event.payload.locale !== this.session.operatorLocale) {
      this.pending.shift();
      this.options.onNotice("Не удалось отправить сообщение на выбранном языке. Повторите отправку.");
      next = this.pending[0];
    }
    if (next && this.transmit(next.event)) {
      this.responseTimer = setTimeout(() => this.socket?.close(), 10000);
    }
  }

  private receive(raw: string) {
    let json: unknown;
    try {
      if (new TextEncoder().encode(raw).length > 49152) return;
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = serverEventSchema.safeParse(json);
    if (!parsed.success || parsed.data.sessionId !== this.session.id) return;
    const event = parsed.data;

    switch (event.type) {
      case "session.ready":
        if (this.handshake === "ready" && event.payload.session.id === this.session.id) {
          this.handshake = "resume";
          this.transmit(this.event({ type: "session.resume", payload: { afterEventId: this.cursor } }));
        }
        break;
      case "session.resume.result":
        if (this.handshake === "resume") {
          this.handshake = "state";
          if (event.payload.status === "gap") {
            this.options.onNotice("Связь восстановлена. Часть сообщений могла не сохраниться.");
          }
        }
        break;
      case "session.state":
        if ((this.handshake === "state" || this.handshake === "live") && event.payload.session.id === this.session.id) {
          this.applyState(event.payload.session);
          if (this.handshake === "state" && !this.stopped) {
            clearTimeout(this.responseTimer);
            this.responseTimer = undefined;
            this.handshake = "live";
            this.reconnects = 0;
            this.options.onStatus("ready");
            this.flush();
          }
        }
        break;
      case "translation.result":
      case "operator.message":
        if (this.handshake === "state" || this.handshake === "live") this.receiveDialogue(event);
        break;
      case "event.ack": {
        const pending = this.pending[0]?.event;
        if (pending?.id !== event.payload.eventId) break;
        if (pending.type === "session.locale.update") {
          this.session = { ...this.session, operatorLocale: pending.payload.locale };
        }
        this.finishPending();
        break;
      }
      case "error":
        this.receiveFailure(event.payload);
        break;
    }
  }

  private applyState(session: Session) {
    this.session = session;
    this.options.onSession(session);
    if (sessionEnded(session)) this.stop();
  }

  private receiveDialogue(event: Extract<ServerEvent, { type: "translation.result" | "operator.message" }>) {
    const { locale, text } = event.payload;
    if (event.type === "translation.result" && event.payload.status === "uncertain") {
      this.options.onRecognitionNotice?.("Жест не распознан. Попросите клиента повторить.");
      return;
    }
    if (event.type === "translation.result" ? event.payload.status !== "translated" : event.payload.phase !== "final") {
      return;
    }
    if (text === null) return;

    const duplicate = this.seen.has(event.id);
    if (!duplicate) {
      this.seen.add(event.id);
      this.cursor = event.id;
      const message: StreamMessage = { id: event.id, kind: "client", locale, text };
      if (event.type === "operator.message") {
        message.kind = "operator";
        message.languageFallback = event.payload.languageFallback;
      } else if (this.handshake === "live") {
        this.options.onRecognitionNotice?.("");
      }
      this.options.onMessage(message);
    }
    this.transmit(this.event({
      type: "event.ack",
      payload: { eventId: event.id, status: duplicate ? "duplicate" : "accepted" },
    }));
  }

  private finishPending() {
    clearTimeout(this.responseTimer);
    this.responseTimer = undefined;
    this.pending.shift();
    this.flush();
  }

  private receiveFailure({ code, eventId, retryable }: Extract<ServerEvent, { type: "error" }>["payload"]) {
    if (code === "SESSION_ENDED") {
      void this.checkTerminalState();
      return;
    }
    const next = this.pending[0];
    if (next && next.event.id === eventId) {
      if (code === "BACKPRESSURE" && retryable && next.retries < 3) {
        clearTimeout(this.responseTimer);
        this.responseTimer = setTimeout(() => {
          this.responseTimer = undefined;
          this.flush();
        }, 500 * 2 ** next.retries++);
        return;
      }
      this.options.onNotice(next.event.type === "operator.message"
        ? "Не удалось отправить сообщение. Повторите отправку."
        : "Не удалось изменить язык. Повторите выбор.");
      if (next.event.type === "session.locale.update" &&
        !this.pending.slice(1).some(({ event }) => event.type === "session.locale.update")) {
        this.options.onLocaleRejected?.(this.session.operatorLocale);
      }
      this.finishPending();
    } else if (code === "TEMPORARY_UNAVAILABLE") {
      this.options.onRecognitionNotice?.("Распознавание недоступно. Продолжите общение вручную.");
    } else if (this.handshake !== "live") {
      this.options.onNotice("Не удалось восстановить сообщения.");
    }
  }
}
