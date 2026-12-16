// @vitest-environment node

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "./contracts";
import { SessionStream } from "./stream";

interface ClientFrame {
  id: string;
  type: string;
  payload: unknown;
}

class TestSocket {
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly connections: TestSocket[] = [];
  readyState = TestSocket.OPEN;
  onmessage?: (event: MessageEvent<unknown>) => void;
  onclose?: (event: { code: number }) => void;
  readonly sent: ClientFrame[] = [];

  constructor(readonly url: URL, readonly protocol: string) {
    TestSocket.connections.push(this);
  }

  send(json: string) {
    this.sent.push(JSON.parse(json) as ClientFrame);
  }

  close(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code });
  }

  receive(session: Session, type: string, payload: unknown, id = crypto.randomUUID()) {
    this.onmessage?.(new MessageEvent("message", {
      data: JSON.stringify({ v: 1, sessionId: session.id, id, type, payload }),
    }));
    return id;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", TestSocket);
  vi.stubGlobal("location", new URL("https://echosign.test"));
});

afterEach(() => {
  TestSocket.connections.length = 0;
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function activeSession(): Session {
  return {
    id: crypto.randomUUID(),
    sector: "public_service",
    status: "active",
    operatorLocale: "ru",
    mobileLocale: "ky",
    historyEnabled: false,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    endedAt: null,
  };
}

function beginReplay(socket: TestSocket, session: Session, status: "ok" | "gap") {
  socket.receive(session, "session.ready", { session, role: "operator", heartbeatIntervalMs: 20000, maxMessageBytes: 49152 });
  socket.receive(session, "session.resume.result", { status });
}

it("resumes after the last rendered event, deduplicates replay, and resends an unacknowledged final", async () => {
  const session = activeSession();
  const issueTicket = vi.fn()
    .mockResolvedValueOnce({ ticket: "first", expiresAt: session.expiresAt })
    .mockResolvedValueOnce({ ticket: "second", expiresAt: session.expiresAt });
  const onMessage = vi.fn();
  const onNotice = vi.fn();
  const onStatus = vi.fn();
  const stream = new SessionStream(session, {
    issueTicket,
    readSession: vi.fn().mockResolvedValue(session),
    onSession: vi.fn(),
    onStatus,
    onMessage,
    onNotice,
  });
  const translation = {
    windowId: crypto.randomUUID(),
    seq: 1,
    status: "translated",
    locale: "ru",
    text: "Здравствуйте",
    glosses: ["HELLO"],
    confidence: 0.95,
    reason: null,
    modelVersion: "test",
  };
  stream.start();
  await vi.advanceTimersByTimeAsync(0);
  const first = TestSocket.connections[0];
  if (!first) throw new Error("Expected initial socket");
  expect(first.url.href).toBe(`wss://echosign.test/v1/sessions/${session.id}/stream?ticket=first`);
  expect(first.protocol).toBe("echosign.v1");
  beginReplay(first, session, "ok");
  expect(first.sent[0]).toMatchObject({ type: "session.resume", payload: { afterEventId: null } });
  first.receive(session, "session.state", { session });
  const firstEvent = first.receive(session, "translation.result", translation);
  expect(onMessage).toHaveBeenCalledWith({ id: firstEvent, kind: "client", locale: "ru", text: "Здравствуйте" });
  expect(stream.sendMessage("Ответ", "typed", "ru")).toBe(true);
  const pending = first.sent.find(({ type }) => type === "operator.message");
  expect(pending).toBeDefined();

  first.close(4002);
  expect(onStatus).toHaveBeenLastCalledWith("reconnecting");
  await vi.advanceTimersByTimeAsync(600);
  const second = TestSocket.connections[1];
  if (!second) throw new Error("Expected replacement socket");
  expect(issueTicket).toHaveBeenLastCalledWith(session.id, true);
  expect(second.url.searchParams.get("ticket")).toBe("second");
  beginReplay(second, session, "gap");
  expect(second.sent[0]).toMatchObject({ type: "session.resume", payload: { afterEventId: firstEvent } });
  second.receive(session, "translation.result", translation, firstEvent);
  const secondEvent = second.receive(session, "translation.result", { ...translation, seq: 2, text: "Помогите" });
  expect(onMessage).toHaveBeenCalledTimes(2);
  expect(onMessage).toHaveBeenLastCalledWith({ id: secondEvent, kind: "client", locale: "ru", text: "Помогите" });
  expect(onNotice).toHaveBeenCalledOnce();
  expect(second.sent[1]).toMatchObject({ type: "event.ack", payload: { eventId: firstEvent, status: "duplicate" } });
  expect(second.sent.some(({ type }) => type === "operator.message")).toBe(false);
  second.receive(session, "session.state", { session });
  expect(second.sent.find(({ type }) => type === "operator.message")).toEqual(pending);

  second.receive(session, "session.state", {
    session: { ...session, status: "closed", endedAt: new Date().toISOString() },
  });
  expect(second.readyState).toBe(3);
  expect(onStatus).toHaveBeenLastCalledWith("stopped");
  await vi.advanceTimersByTimeAsync(10000);
  expect(issueTicket).toHaveBeenCalledTimes(2);
});

it("waits for locale acknowledgement before sending and drops a final dependent on a rejected locale", async () => {
  const session = activeSession();
  const onLocaleRejected = vi.fn();
  const stream = new SessionStream(session, {
    issueTicket: vi.fn().mockResolvedValue({ ticket: "first", expiresAt: session.expiresAt }),
    readSession: vi.fn().mockResolvedValue(session),
    onSession: vi.fn(),
    onStatus: vi.fn(),
    onMessage: vi.fn(),
    onNotice: vi.fn(),
    onLocaleRejected,
  });
  stream.start();
  await vi.advanceTimersByTimeAsync(0);
  const [socket] = TestSocket.connections;
  if (!socket) throw new Error("Expected initial socket");
  beginReplay(socket, session, "ok");
  socket.receive(session, "session.state", { session });
  expect(stream.updateLocale("ky")).toBe(true);
  expect(stream.sendMessage("Саламатсызбы", "typed", "ky")).toBe(true);
  const [rejected] = socket.sent.filter(({ type }) => type === "session.locale.update");
  if (!rejected) throw new Error("Expected a locale change before the final");
  expect(socket.sent).toHaveLength(2);
  socket.receive(session, "error", {
    code: "CONFLICT", message: "Rejected locale update", eventId: rejected.id, retryable: false,
  });
  expect(onLocaleRejected).toHaveBeenCalledWith("ru");
  expect(socket.sent).toHaveLength(2);

  expect(stream.updateLocale("ky")).toBe(true);
  expect(stream.sendMessage("Саламатсызбы", "stt", "ky")).toBe(true);
  const accepted = socket.sent.at(-1);
  expect(accepted?.type).toBe("session.locale.update");
  socket.receive(session, "event.ack", { eventId: accepted?.id, status: "accepted" });
  expect(socket.sent.at(-1)).toMatchObject({
    type: "operator.message", payload: { source: "stt", text: "Саламатсызбы", locale: "ky" },
  });
  stream.stop();
});

it("checks the REST session after a failed upgrade and stops reconnecting for a closed session", async () => {
  const session = activeSession();
  const ended = { ...session, status: "closed", endedAt: new Date().toISOString() } satisfies Session;
  const issueTicket = vi.fn().mockResolvedValue({ ticket: "first", expiresAt: session.expiresAt });
  const readSession = vi.fn().mockResolvedValue(ended);
  const onSession = vi.fn();
  const onStatus = vi.fn();
  const stream = new SessionStream(session, {
    issueTicket,
    readSession,
    onSession,
    onStatus,
    onMessage: vi.fn(),
    onNotice: vi.fn(),
  });
  stream.start();
  await vi.advanceTimersByTimeAsync(0);
  const [socket] = TestSocket.connections;
  if (!socket) throw new Error("Expected initial socket");
  socket.close(1006);
  await vi.advanceTimersByTimeAsync(2000);
  expect(readSession).toHaveBeenCalledWith(session.id);
  expect(onSession).toHaveBeenCalledWith(ended);
  expect(onStatus).toHaveBeenLastCalledWith("stopped");
  expect(issueTicket).toHaveBeenCalledOnce();
});

it("stops after a failed upgrade when the REST session check cannot restore authentication", async () => {
  const session = activeSession();
  const issueTicket = vi.fn().mockResolvedValue({ ticket: "first", expiresAt: session.expiresAt });
  const onStatus = vi.fn();
  const onNotice = vi.fn();
  const stream = new SessionStream(session, {
    issueTicket,
    readSession: vi.fn().mockRejectedValue({ status: 401 }),
    onSession: vi.fn(),
    onStatus,
    onMessage: vi.fn(),
    onNotice,
  });
  stream.start();
  await vi.advanceTimersByTimeAsync(0);
  const [socket] = TestSocket.connections;
  if (!socket) throw new Error("Expected initial socket");
  socket.close(1006);
  await vi.advanceTimersByTimeAsync(2000);
  expect(issueTicket).toHaveBeenCalledOnce();
  expect(onStatus).toHaveBeenLastCalledWith("stopped");
  expect(onNotice).toHaveBeenLastCalledWith("Не удалось восстановить вход. Войдите снова.");
});

it("keeps the reconnect notice and clears the recognition fallback on a new live translation", async () => {
  const session = activeSession();
  const onNotice = vi.fn();
  const onRecognitionNotice = vi.fn();
  const stream = new SessionStream(session, {
    issueTicket: vi.fn().mockResolvedValue({ ticket: "first", expiresAt: session.expiresAt }),
    readSession: vi.fn().mockResolvedValue(session),
    onSession: vi.fn(),
    onStatus: vi.fn(),
    onMessage: vi.fn(),
    onNotice,
    onRecognitionNotice,
  });
  const translation = {
    windowId: crypto.randomUUID(), seq: 1, status: "translated", locale: "ru", text: "Здравствуйте",
    glosses: ["hello"], confidence: 0.9, reason: null, modelVersion: "test",
  };
  stream.start();
  await vi.advanceTimersByTimeAsync(0);
  const [socket] = TestSocket.connections;
  if (!socket) throw new Error("Expected initial socket");
  beginReplay(socket, session, "gap");
  socket.receive(session, "error", {
    code: "TEMPORARY_UNAVAILABLE", message: "Model unavailable", eventId: null, retryable: false,
  });
  expect(onRecognitionNotice).toHaveBeenLastCalledWith("Распознавание недоступно. Продолжите общение вручную.");
  const replayed = socket.receive(session, "translation.result", translation);
  expect(onRecognitionNotice).toHaveBeenCalledOnce();
  socket.receive(session, "session.state", { session });
  socket.receive(session, "translation.result", {
    ...translation, seq: 2, status: "uncertain", text: null, reason: "low_confidence",
  });
  expect(onRecognitionNotice).toHaveBeenLastCalledWith("Жест не распознан. Попросите клиента повторить.");
  socket.receive(session, "translation.result", translation, replayed);
  expect(onRecognitionNotice).toHaveBeenCalledTimes(2);
  socket.receive(session, "translation.result", { ...translation, seq: 3 });
  expect(onRecognitionNotice).toHaveBeenLastCalledWith("");
  expect(onNotice).toHaveBeenCalledOnce();
  expect(onNotice).toHaveBeenCalledWith("Связь восстановлена. Часть сообщений могла не сохраниться.");
  stream.stop();
});
