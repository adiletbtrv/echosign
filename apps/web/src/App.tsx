import { LanguageProvider, LanguageSelect, useUiLanguage } from "./i18n";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { Welcome, Wordmark, ContrastButton } from "./Welcome";
import { ParticleHand } from "./ParticleHand";
import { hasPreviousLogin } from "./auth-version";

type Station = typeof import("./Workspace");
const loadFailure = "Не удалось загрузить консоль. Проверьте связь и повторите.";
const guestAccess = () => null;
const guestSubscribe = () => () => {};


function initialContrast() {
  try {
    return localStorage.getItem("echosign-contrast") === "high";
  } catch {
    return false;
  }
}

function subscribeHash(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

export function App() {
  return <LanguageProvider><AppContent /></LanguageProvider>;
}

function AppContent() {
  const { t } = useUiLanguage();
  const loginPage = useSyncExternalStore(subscribeHash, () => window.location.hash === "#login");
  const [station, setStation] = useState<Station | null>(null);
  const access = useSyncExternalStore(station?.api.subscribe ?? guestSubscribe, station?.api.getAccess ?? guestAccess);
  const [loading, setLoading] = useState(hasPreviousLogin);
  const [contrast, setContrast] = useState(initialContrast);
  const [error, setError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const signingOutLock = useRef(false);

  useEffect(() => {
    if (!loading) return;
    let current = true;
    void import("./Workspace").then(async (module) => {
      if (!current) return;
      setStation(module);
      try {
        await module.api.restore();
      } catch (reason) {
        if (current) setError(module.describeError(reason));
      }
    }, () => {
      if (current) setError(loadFailure);
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [loading]);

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
    if (!station || signingOutLock.current) return;
    signingOutLock.current = true;
    window.history.replaceState(null, "", "#login");
    setSigningOut(true);
    setError("");
    try {
      await station.api.logout();
    } catch (reason) {
      setError(station.describeError(reason));
    } finally {
      signingOutLock.current = false;
      setSigningOut(false);
    }
  }

  if (!access && !loginPage) {
    return <Welcome contrast={contrast} toggle={toggleContrast} />;
  }

  return (
    <div className={access ? "app-shell" : "app-shell guest"} data-contrast={contrast ? "high" : "standard"}>
      <a className="skip-link" href={access ? "#main" : "#login"}>{t("Перейти к содержимому")}</a>
      <header className="topbar">
        <div className="page topbar-inner flex items-center justify-between gap-3">
          <Wordmark linked={!access} />
          <div className="flex flex-wrap justify-end gap-2">
            <LanguageSelect />
            <ContrastButton active={contrast} toggle={toggleContrast} />
            {access && <button type="button" className="button header-button" disabled={signingOut} onClick={() => void logout()}>
              {signingOut ? t("Выходим...") : t("Выйти")}
            </button>}
          </div>
        </div>
      </header>
      <main className="page main" id={access ? "main" : "login"} tabIndex={-1}>
        {error && access && <p className="notice" role="alert">{t(error)}</p>}
        {loading ? <p role="status">{t("Проверяем вход...")}</p>
          : station && access ? <station.Workspace key={access.user.id} reviewer={access.user.role === "reviewer"} blocked={signingOut} />
          : <Login initialError={error} onLoad={setStation} />}
      </main>
    </div>
  );
}

function Login({ initialError, onLoad }: { initialError: string; onLoad: (station: Station) => void }) {
  const { t } = useUiLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const [shown, setShown] = useState(false);
  const emailField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    document.documentElement.scrollTop = 0;
    emailField.current?.focus({ preventScroll: true });
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    let station: Station | undefined;
    try {
      station = await import("./Workspace");
      onLoad(station);
      await station.api.login(String(form.get("email")).trim(), String(form.get("password")));
    } catch (reason) {
      setError(station ? station.describeError(reason) : loadFailure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="entry">
    <form className="login" onSubmit={(event) => void submit(event)}>
      <div>
        <a href="#top" className="back-home">{t("На главную")}</a>
        <h1>{t("Вход в EchoSign")}</h1>
        <p className="muted">{t("Войдите с рабочей учетной записью.")}</p>
      </div>
      <label>{t("Рабочая почта")}
        <input ref={emailField} name="email" type="email" placeholder="name@company.kg" autoComplete="username" maxLength={254} required />
      </label>
      <div className="password">
        <label htmlFor="password">{t("Пароль")}</label>
        <input id="password" name="password" type={shown ? "text" : "password"} placeholder={t("Введите пароль")} autoComplete="current-password" maxLength={128} required />
        <button type="button" aria-label={shown ? t("Скрыть символы") : t("Показать символы")} onClick={() => setShown(!shown)}>
          <svg aria-hidden="true" width="22" height="22" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 12Q12 -4 22 12Q12 28 2 12Z"/><circle cx="12" cy="12" r="3"/>{shown && <path d="m3 3 18 18"/>}
          </svg>
        </button>
      </div>
      {error && <p className="notice" role="alert">{t(error)}</p>}
      <button className="button primary" disabled={busy}>{busy ? t("Входим...") : t("Войти")}
        <svg aria-hidden="true" width="20" height="20" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
      </button>
    </form>
    <ParticleHand />
    </div>
  );
}
