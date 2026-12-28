import { useUiLanguage } from "./i18n";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { api, ApiError } from "./api";
import type { Locale, Sector, Session, SessionQr } from "./contracts";
import { phrases, sectors } from "./phrases";
import { useSpeech } from "./speech";
import { Reports } from "./Reports";
import { serverNow } from "./server-clock";
import { SessionStream } from "./stream";
import type { StreamMessage, StreamStatus } from "./stream";

export { api };

export function describeError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === "QR_UNAVAILABLE") return "QR-код недоступен. Обновите код или создайте новую сессию.";
    if (error.status === 401) return "Вход не выполнен. Проверьте почту и пароль или войдите снова.";
    if (error.status === 403) return "Для этого действия нужны другие права доступа.";
    if (error.status === 404) return "Сессия недоступна.";
    if (error.status === 409) return "Состояние сессии изменилось.";
    if (error.status === 429) return "Слишком много запросов. Повторите чуть позже.";
  }
  return error instanceof ApiError ? error.message : "Не удалось выполнить запрос. Проверьте связь и повторите.";
}

function terminal(session: Session) {
  return session.status === "closed" || session.status === "expired";
}

export function Workspace({ reviewer, blocked }: { reviewer: boolean; blocked: boolean }) {
  const { t } = useUiLanguage();
  const [reports, setReports] = useState(false);
  return (
    <>
      <div className="workspace-head">
        <h1>{reviewer ? t("Проверка жестов") : t("Консоль оператора")}</h1>
        <nav aria-label={t("Разделы")}>
          <button aria-pressed={!reports} onClick={() => setReports(false)}>{reviewer ? t("Примеры") : t("Сессия")}</button>
          <button aria-pressed={reports} onClick={() => setReports(true)}>{t("Аналитика")}</button>
        </nav>
      </div>
      {!reviewer && <div hidden={reports}><Console blocked={blocked} visible={!reports} /></div>}
      {(reports || reviewer) && <Reports key={String(reports)} reviewer={reviewer} samples={!reports} />}
    </>
  );
}

const streamLabels: Record<StreamStatus, string> = {
  connecting: "Подключаем канал",
  ready: "Канал работает",
  reconnecting: "Восстанавливаем связь",
  stopped: "Канал закрыт",
};

function Console({ blocked, visible }: { blocked: boolean; visible: boolean }) {
  const { t } = useUiLanguage();
  const [session, setSession] = useState<Session | null>(null);
  const [qr, setQr] = useState<SessionQr["qr"] | null>(null);
  const [sector, setSector] = useState<Sector>("public_service");
  const [locale, setLocale] = useState<Locale>("ru");
  const [historyRequested, setHistoryRequested] = useState(false);
  const [messages, setMessages] = useState<StreamMessage[]>([]);
  const [streamStatus, setStreamStatus] = useState<StreamStatus>("stopped");
  const [streamNotice, setStreamNotice] = useState("");
  const [recognitionNotice, setRecognitionNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const stream = useRef<SessionStream | null>(null);
  const currentSession = useRef<Session | null>(null);
  const operation = useRef(false);
  const writeKey = useRef<{ fingerprint: string; key: string } | null>(null);
  const station = useRef<HTMLHeadingElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (visible && log.current && follow.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, visible]);
  useEffect(() => { station.current?.focus(); }, []);
  useEffect(() => () => { stream.current?.stop(); }, []);

  function applySession(next: Session) {
    currentSession.current = next;
    setSession(next);
    if (next.status !== "waiting") setQr(null);
  }

  async function changeSession(action: "create" | "rotate" | "close") {
    if (operation.current || blocked) return;
    const previous = currentSession.current;
    if (action !== "create" && !previous) return;
    setError("");
    setBusy(true);
    operation.current = true;
    try {
      if (action === "close" && previous) {
        const next = await api.closeSession(previous.id);
        stream.current?.stop();
        applySession(next);
        station.current?.focus();
        writeKey.current = null;
        return;
      }

      const fingerprint = action === "create" ? `create:${sector}:${locale}:${historyRequested}` : `rotate:${previous?.id}`;
      if (writeKey.current?.fingerprint !== fingerprint) {
        writeKey.current = { fingerprint, key: crypto.randomUUID() };
      }
      const { key } = writeKey.current;
      const response = action === "create"
        ? await api.createSession({ sector, operatorLocale: locale, historyRequested }, key)
        : await api.rotateQr(previous!.id, key);
      writeKey.current = null;

      if (action === "create") {
        setHistoryRequested(false);
        stream.current?.stop();
        follow.current = true;
        setMessages([]);
        setStreamNotice("");
        setRecognitionNotice("");
        applySession(response.session);
        setLocale(response.session.operatorLocale);
        setQr(response.session.status === "waiting" ? response.qr : null);
        station.current?.focus();
        const connection = new SessionStream(response.session, {
          issueTicket: (id, forceRefresh) => api.issueTicket(id, forceRefresh),
          readSession: (id) => api.readSession(id),
          onSession: applySession,
          onStatus: setStreamStatus,
          onMessage: (message) => setMessages((items) => [...items, message]),
          onNotice: setStreamNotice,
          onRecognitionNotice: setRecognitionNotice,
          onLocaleRejected: setLocale,
          isAuthError: (reason) => reason instanceof ApiError && reason.status === 401,
        });
        stream.current = connection;
        connection.start();
      } else if (currentSession.current?.status === "waiting") {
        setQr(response.qr);
      }
    } catch (reason) {
      const apiError = reason instanceof ApiError ? reason : null;
      if (apiError && [400, 403, 404, 409, 410].includes(apiError.status)) writeKey.current = null;
      setError(describeError(reason));
      if (previous && (apiError?.status === 410 || apiError?.status === 409)) {
        setQr(null);
        try {
          const next = await api.readSession(previous.id);
          if (terminal(next)) stream.current?.stop();
          applySession(next);
        } catch {
          // Preserve the original operation error.
        }
      }
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  const active = session !== null && !terminal(session);
  const canSend = !blocked && !busy && session?.status === "active" && streamStatus === "ready";
  const canChangeLocale = !blocked && !busy && (!active || streamStatus === "ready");

  function changeLocale(next: Locale) {
    if (!active || stream.current?.updateLocale(next)) setLocale(next);
  }

  function send(text: string, source: "typed" | "stt") {
    if (!canSend) return false;
    return stream.current?.sendMessage(text, source, locale) ?? false;
  }

  return (
    <div className="console grid gap-5">
      <section className="panel station" aria-labelledby="station-heading">
        <h2 ref={station} tabIndex={-1} id="station-heading">{t("Подключение клиента")}</h2>
        {!active && <p className="muted">{t("Выберите стойку и покажите QR-код клиенту для сканирования в EchoSign.")}</p>}
        <div className="grid gap-3">
          <label>{t("Стойка")}
            <select value={sector} disabled={active || busy || blocked} onChange={(event) => setSector(event.target.value as Sector)}>
              {Object.entries(sectors).map(([value, name]) => <option key={value} value={value}>{t(name)}</option>)}
            </select>
          </label>
          <label>{t("Язык ответа")}
            <select value={locale} disabled={!canChangeLocale} onChange={(event) => changeLocale(event.target.value === "ky" ? "ky" : "ru")}>
              <option value="ru">RU - Русский</option>
              <option value="ky">KY - Кыргызча</option>
            </select>
          </label>
          {!active && <label className="history-choice">
            <input type="checkbox" checked={historyRequested} disabled={busy || blocked}
              onChange={(event) => setHistoryRequested(event.target.checked)} />
            <span>{t("Сохранить текст на 24 часа с согласия клиента")}</span>
          </label>}
        </div>
        {session && (
          <div className="connection" data-status={session.status} role="status">
            <strong>{t({
              waiting: "Ожидаем клиента",
              active: "Клиент подключился",
              closed: "Сессия закрыта",
              expired: "Время сессии истекло",
            }[session.status])}</strong>
            <span>{t(streamLabels[streamStatus])}</span>
            {session.status === "active" && <span>{session.historyEnabled
              ? t("История включена на 24 часа") : t("История отключена")}</span>}
          </div>
        )}
        {session?.status === "waiting" && <QrPanel qr={qr} />}
        {error && <p className="notice" role="alert">{t(error)}</p>}
        <div className="grid gap-2">
          {!active && <button className="button primary" disabled={busy || blocked} onClick={() => void changeSession("create")}>
            {busy ? t("Создаем сессию...") : t("Создать QR-сессию")}
          </button>}
          {session?.status === "waiting" && <button className="button primary" disabled={busy || blocked} onClick={() => void changeSession("rotate")}>
            {t("Обновить QR-код")}
          </button>}
          {active && <button className="button secondary" disabled={busy || blocked} onClick={() => void changeSession("close")}>
            {t("Закрыть сессию")}
          </button>}
        </div>
      </section>
      <section className="panel dialogue" aria-labelledby="dialogue-heading">
        <h2 id="dialogue-heading">{t("Диалог")}</h2>
        {streamNotice && <p className="notice" role="status">{t(streamNotice)}</p>}
        {recognitionNotice && <p className="notice" role="status">{t(recognitionNotice)}</p>}
        <div className="transcript">
          <div ref={log} role="log" aria-label={t("Сообщения")} tabIndex={messages.length ? 0 : undefined}
            onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }}>
            {!messages.length && <div className="empty">
              <svg aria-hidden="true" width="48" height="48" fill="none" viewBox="0 0 48 48" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 29H6V11a4 4 0 0 1 4-4h19a4 4 0 0 1 4 4v5M14 15h10M14 21h4"/><path d="M20 21h18a4 4 0 0 1 4 4v17l-8-5H20a4 4 0 0 1-4-4v-8a4 4 0 0 1 4-4Z"/><path d="M24 29h10"/></svg>
              <p className="muted">{active ? t("Здесь появятся сообщения сессии.") : t("Создайте сессию, чтобы начать диалог.")}</p>
            </div>}
            {messages.length > 0 && <ol className="grid gap-2">
              {messages.map((message) => (
                <li key={message.id} className={`message ${message.kind}`}>
                  <strong>{message.kind === "client" ? t("Клиент") : t("Оператор")}</strong>
                  <p lang={message.locale}>{message.text}</p>
                  {message.languageFallback && <span className="muted">{t("Исходный язык")}</span>}
                </li>
              ))}
            </ol>}
          </div>
        </div>
        <Composer key={session?.id ?? "new"} enabled={canSend && visible} sector={sector} locale={locale} send={send}
          sendPhrase={(id) => canSend && stream.current?.sendPhrase(id, locale)} />
      </section>
    </div>
  );
}

function remainingSeconds(expiry: number) {
  // HTTP Date drops milliseconds. Rounding up must not exceed the 60-second QR lifetime.
  const seconds = Math.ceil((expiry - serverNow()) / 1000);
  return Math.min(60, Math.max(0, seconds));
}

function QrPanel({ qr }: { qr: SessionQr["qr"] | null }) {
  const { t } = useUiLanguage();
  const payload = qr ? JSON.stringify(qr.payload) : "";
  const expiry = qr ? Date.parse(qr.expiresAt) : 0;
  const [countdown, setCountdown] = useState(() => ({ expiry, seconds: remainingSeconds(expiry) }));
  const [image, setImage] = useState<{ payload: string; url: string } | null>(null);
  const [failed, setFailed] = useState("");
  const seconds = countdown.expiry === expiry ? countdown.seconds : remainingSeconds(expiry);

  useEffect(() => {
    if (!payload) return;
    let current = true;
    void import("qrcode")
      .then(({ default: QRCode }) => QRCode.toDataURL(payload, { errorCorrectionLevel: "M", width: 288, margin: 4 }))
      .then((url) => { if (current) setImage({ payload, url }); })
      .catch(() => { if (current) setFailed(payload); });
    return () => { current = false; };
  }, [payload]);

  useEffect(() => {
    if (!expiry) return;
    const update = () => {
      const next = remainingSeconds(expiry);
      setCountdown((current) => (
        current.expiry === expiry && current.seconds === next ? current : { expiry, seconds: next }
      ));
      return next;
    };
    if (update() <= 0) return;
    const timer = window.setInterval(() => {
      if (update() <= 0) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [expiry]);

  return (
    <div className="qr">
      {qr && seconds > 0 ? (
        <>
          {image?.payload === payload ? <img src={image.url} width="216" height="216" alt={t("QR-код для подключения в приложении EchoSign")} />
            : failed === payload ? <p role="alert">{t("Не удалось показать QR-код. Обновите его.")}</p>
            : <p role="status">{t("Готовим QR-код...")}</p>}
          <p role="timer" aria-live="off">{t("Код действует еще {seconds} с").replace("{seconds}", String(seconds))}</p>
        </>
      ) : <p role="status">{qr ? t("Срок QR-кода истек. Обновите код.") : t("QR-код недоступен.")}</p>}
    </div>
  );
}

function Composer({ enabled, locale, sector, send, sendPhrase }: {
  enabled: boolean;
  locale: Locale;
  sector: Sector;
  send: (text: string, source: "typed" | "stt") => boolean;
  sendPhrase: (id: string) => void;
}) {
  const { t } = useUiLanguage();
  const [draft, setDraft] = useState("");
  const [dictation, setDictation] = useState<string | null>(null);
  const speech = useSpeech(enabled, locale, (text) => { setDraft(text); setDictation(text); });
  const canSubmit = enabled && draft.trim().length > 0 && Array.from(draft.trim()).length <= 1000;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || speech.recording) return;
    if (send(draft.trim(), draft === dictation ? "stt" : "typed")) {
      setDraft("");
      setDictation(null);
    }
  }

  return (
    <div className="composer grid gap-4">
      <form className="grid gap-2" onSubmit={submit}>
        <label>{t("Ответ клиенту")}
          <textarea rows={2} placeholder={enabled ? t("Введите сообщение") : t("Доступно после подключения клиента")} value={draft} onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            readOnly={speech.recording} disabled={!enabled} lang={locale} aria-describedby="answer-help" />
        </label>
        <p className="muted" id="answer-help">{t("Ctrl + Enter для отправки")} <span>{Array.from(draft.trim()).length} / 1000</span></p>
        <div className="flex flex-wrap gap-2">
          <button className="button primary" disabled={!canSubmit || speech.recording}>{t("Отправить")}</button>
          {speech.supported && <button type="button" className="button secondary" aria-pressed={speech.recording}
            disabled={!enabled} onClick={speech.toggle}>{speech.recording ? t("Остановить запись") : t("Включить микрофон")}</button>}
        </div>
        <p className="muted" role="status">{t(speech.status)}</p>
      </form>
      <fieldset className="phrase-list" disabled={!enabled}>
        <legend>{t("Быстрые фразы")} - {t(sectors[sector])}</legend>
        <div className="flex flex-wrap gap-2">
          {phrases[sector].map((phrase) => (
            <button key={phrase.id} type="button" className="button secondary" lang={locale} onClick={() => sendPhrase(phrase.id)}>
              {phrase[locale]}
            </button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
