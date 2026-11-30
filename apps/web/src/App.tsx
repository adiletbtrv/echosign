import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import QRCode from "qrcode";
import { api, ApiError } from "./api";
import type { Locale, Sector, Session, SessionQr } from "./contracts";
import { phrases, sectors } from "./phrases";
import { useSpeech } from "./speech";
import { SessionStream } from "./stream";
import type { StreamMessage, StreamStatus } from "./stream";

function describeError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === "QR_UNAVAILABLE") return "QR-код недоступен. Обновите код или создайте новую сессию.";
    if (error.status === 401) return "Вход не выполнен. Проверьте почту и пароль или войдите снова.";
    if (error.status === 403) return "Доступ к консоли разрешен только оператору.";
    if (error.status === 404) return "Сессия недоступна.";
    if (error.status === 409) return "Состояние сессии изменилось.";
    if (error.status === 429) return "Слишком много запросов. Повторите чуть позже.";
  }
  return error instanceof ApiError ? error.message : "Не удалось выполнить запрос. Проверьте связь и повторите.";
}

function terminal(session: Session) {
  return session.status === "closed" || session.status === "expired";
}

function initialContrast() {
  try {
    return localStorage.getItem("echosign-contrast") === "high";
  } catch {
    return false;
  }
}

export function App() {
  const access = useSyncExternalStore(api.subscribe, api.getAccess);
  const [loading, setLoading] = useState(true);
  const [contrast, setContrast] = useState(initialContrast);
  const [error, setError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const signingOutLock = useRef(false);

  useEffect(() => {
    let current = true;
    void api.restore().catch((reason: unknown) => {
      if (current) setError(describeError(reason));
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, []);

  function toggleContrast() {
    const next = !contrast;
    setContrast(next);
    try {
      localStorage.setItem("echosign-contrast", next ? "high" : "standard");
    } catch {
      // The switch remains usable when storage is disabled.
    }
  }

  async function logout() {
    if (signingOutLock.current) return;
    signingOutLock.current = true;
    setSigningOut(true);
    setError("");
    try {
      await api.logout();
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      signingOutLock.current = false;
      setSigningOut(false);
    }
  }

  return (
    <div className="app-shell" data-contrast={contrast ? "high" : "standard"}>
      <a className="skip-link" href="#main">Перейти к содержимому</a>
      <header className="topbar">
        <div className="page topbar-inner flex items-center justify-between gap-3">
          <div className="brand">
            <img src="/icon.svg" alt="" width="36" height="36" />
            EchoSign
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="button header-button" aria-pressed={contrast} onClick={toggleContrast}>
              Высокий контраст
            </button>
            {access && <button type="button" className="button header-button" disabled={signingOut} onClick={() => void logout()}>
              {signingOut ? "Выходим..." : "Выйти"}
            </button>}
          </div>
        </div>
      </header>
      <main className="page main" id="main" tabIndex={-1}>
        <h1>Консоль оператора</h1>
        {error && <p className="notice" role="alert">{error}</p>}
        {loading ? <p role="status">Проверяем вход...</p>
          : access?.user.role === "operator" ? <Console key={access.user.id} blocked={signingOut} />
          : access ? <p role="alert">Для работы в консоли войдите с учетной записью оператора.</p>
          : <Login />}
      </main>
    </div>
  );
}

function Login() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const emailField = useRef<HTMLInputElement>(null);
  useEffect(() => { emailField.current?.focus(); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api.login(String(form.get("email")).trim(), String(form.get("password")));
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel login grid gap-4" onSubmit={(event) => void submit(event)}>
      <h2>Вход оператора</h2>
      <label>Рабочая почта
        <input ref={emailField} name="email" type="email" autoComplete="username" maxLength={254} required />
      </label>
      <label>Пароль
        <input name="password" type="password" autoComplete="current-password" maxLength={128} required />
      </label>
      {error && <p className="notice" role="alert">{error}</p>}
      <button className="button primary" disabled={busy}>{busy ? "Входим..." : "Войти"}</button>
    </form>
  );
}

const streamLabels: Record<StreamStatus, string> = {
  connecting: "Подключаем канал",
  ready: "Канал работает",
  reconnecting: "Восстанавливаем связь",
  stopped: "Канал закрыт",
};

function Console({ blocked }: { blocked: boolean }) {
  const [session, setSession] = useState<Session | null>(null);
  const [qr, setQr] = useState<SessionQr["qr"] | null>(null);
  const [sector, setSector] = useState<Sector>("public_service");
  const [locale, setLocale] = useState<Locale>("ru");
  const [messages, setMessages] = useState<StreamMessage[]>([]);
  const [streamStatus, setStreamStatus] = useState<StreamStatus>("stopped");
  const [streamNotice, setStreamNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const stream = useRef<SessionStream | null>(null);
  const currentSession = useRef<Session | null>(null);
  const operation = useRef(false);
  const writeKey = useRef<{ fingerprint: string; key: string } | null>(null);
  const station = useRef<HTMLHeadingElement>(null);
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

      const fingerprint = action === "create" ? `create:${sector}:${locale}` : `rotate:${previous?.id}`;
      if (writeKey.current?.fingerprint !== fingerprint) {
        writeKey.current = { fingerprint, key: crypto.randomUUID() };
      }
      const { key } = writeKey.current;
      const response = action === "create"
        ? await api.createSession({ sector, operatorLocale: locale }, key)
        : await api.rotateQr(previous!.id, key);
      writeKey.current = null;

      if (action === "create") {
        stream.current?.stop();
        setMessages([]);
        setStreamNotice("");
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
        <h2 ref={station} tabIndex={-1} id="station-heading">Подключение клиента</h2>
        <div className="grid gap-3">
          <label>Стойка
            <select value={sector} disabled={active || busy || blocked} onChange={(event) => setSector(event.target.value as Sector)}>
              {Object.entries(sectors).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
          <label>Язык ответа
            <select value={locale} disabled={!canChangeLocale} onChange={(event) => changeLocale(event.target.value === "ky" ? "ky" : "ru")}>
              <option value="ru">RU - Русский</option>
              <option value="ky">KY - Кыргызча</option>
            </select>
          </label>
        </div>
        {session && (
          <div className="connection" role="status">
            <strong>{{
              waiting: "Ожидаем клиента",
              active: "Клиент подключился",
              closed: "Сессия закрыта",
              expired: "Время сессии истекло",
            }[session.status]}</strong>
            <span>{streamLabels[streamStatus]}</span>
          </div>
        )}
        {session?.status === "waiting" && <QrPanel qr={qr} />}
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="grid gap-2">
          {!active && <button className="button primary" disabled={busy || blocked} onClick={() => void changeSession("create")}>
            {busy ? "Создаем сессию..." : "Создать QR-сессию"}
          </button>}
          {session?.status === "waiting" && <button className="button primary" disabled={busy || blocked} onClick={() => void changeSession("rotate")}>
            Обновить QR-код
          </button>}
          {active && <button className="button secondary" disabled={busy || blocked} onClick={() => void changeSession("close")}>
            Закрыть сессию
          </button>}
        </div>
      </section>
      <section className="panel dialogue" aria-labelledby="dialogue-heading">
        <h2 id="dialogue-heading">Диалог</h2>
        {streamNotice && <p className="notice" role="status">{streamNotice}</p>}
        <div className="transcript">
          <div role="log" aria-label="Сообщения" tabIndex={messages.length ? 0 : undefined}>
            {!messages.length && <p className="muted">{active ? "Здесь появятся сообщения сессии." : "Создайте сессию, чтобы начать диалог."}</p>}
            {messages.length > 0 && <ol className="grid gap-2">
              {messages.map((message) => (
                <li key={message.id} className={`message ${message.kind}`}>
                  <strong>{message.kind === "client" ? "Клиент" : "Оператор"}</strong>
                  <p lang={message.locale}>{message.text}</p>
                  {message.languageFallback && <span className="muted">Исходный язык</span>}
                </li>
              ))}
            </ol>}
          </div>
        </div>
        <Composer key={session?.id ?? "new"} enabled={canSend} sector={sector} locale={locale} send={send} />
      </section>
    </div>
  );
}

function remainingSeconds(expiry: number) {
  return expiry ? Math.max(0, Math.ceil((expiry - Date.now()) / 1000)) : 0;
}

function QrPanel({ qr }: { qr: SessionQr["qr"] | null }) {
  const payload = qr ? JSON.stringify(qr.payload) : "";
  const expiry = qr ? Date.parse(qr.expiresAt) : 0;
  const [countdown, setCountdown] = useState(() => ({ expiry, seconds: remainingSeconds(expiry) }));
  const [image, setImage] = useState<{ payload: string; url: string } | null>(null);
  const [failed, setFailed] = useState("");
  const seconds = countdown.expiry === expiry ? countdown.seconds : remainingSeconds(expiry);

  useEffect(() => {
    if (!payload) return;
    let current = true;
    void QRCode.toDataURL(payload, { errorCorrectionLevel: "M", width: 288, margin: 4 })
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
          {image?.payload === payload ? <img src={image.url} width="216" height="216" alt="QR-код для подключения в приложении EchoSign" />
            : failed === payload ? <p role="alert">Не удалось показать QR-код. Обновите его.</p>
            : <p role="status">Готовим QR-код...</p>}
          <p role="timer" aria-live="off">Код действует еще {seconds} с</p>
        </>
      ) : <p role="status">{qr ? "Срок QR-кода истек. Обновите код." : "QR-код недоступен."}</p>}
    </div>
  );
}

function Composer({ enabled, locale, sector, send }: {
  enabled: boolean;
  locale: Locale;
  sector: Sector;
  send: (text: string, source: "typed" | "stt") => boolean;
}) {
  const [draft, setDraft] = useState("");
  const [dictation, setDictation] = useState<string | null>(null);
  const speech = useSpeech(enabled, locale, (text) => { setDraft(text); setDictation(text); });
  const canSubmit = enabled && draft.trim().length > 0 && Array.from(draft.trim()).length <= 1000;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    if (send(draft.trim(), draft === dictation ? "stt" : "typed")) {
      setDraft("");
      setDictation(null);
    }
  }

  return (
    <div className="composer grid gap-4">
      <form className="grid gap-2" onSubmit={submit}>
        <label>Ответ клиенту
          <textarea rows={3} value={draft} onChange={(event) => setDraft(event.target.value)}
            readOnly={speech.recording} disabled={!enabled} lang={locale} aria-describedby="answer-help" />
        </label>
        <p className="muted" id="answer-help">{Array.from(draft.trim()).length} / 1000</p>
        <div className="flex flex-wrap gap-2">
          <button className="button primary" disabled={!canSubmit || speech.recording}>Отправить</button>
          {speech.supported && <button type="button" className="button secondary" aria-pressed={speech.recording}
            disabled={!enabled} onClick={speech.toggle}>{speech.recording ? "Остановить запись" : "Включить микрофон"}</button>}
        </div>
        <p className="muted" role="status">{speech.status}</p>
      </form>
      <fieldset className="phrase-list" disabled={!enabled}>
        <legend>Быстрые фразы - {sectors[sector]}</legend>
        <div className="flex flex-wrap gap-2">
          {phrases[sector][locale].map((phrase) => (
            <button key={phrase} type="button" className="button secondary" lang={locale} onClick={() => send(phrase, "typed")}>
              {phrase}
            </button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
