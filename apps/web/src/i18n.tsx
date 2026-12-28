import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { messages } from "./messages";

type UiLanguage = "ru" | "ky" | "en";
const languageKey = "echosign.ui-locale";
const languageNames = { ru: "Русский", ky: "Кыргызча", en: "English" } as const;
const isLanguage = (value: unknown): value is UiLanguage => value === "ru" || value === "ky" || value === "en";

function initialLanguage(): UiLanguage {
  const requested = new URLSearchParams(window.location.search).get("lang");
  if (isLanguage(requested)) return requested;
  try {
    const saved = localStorage.getItem(languageKey);
    if (isLanguage(saved)) return saved;
  } catch {
    // Use the browser preference when site storage is unavailable.
  }
  for (const tag of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    const language = tag?.toLowerCase().split("-")[0];
    if (isLanguage(language)) return language;
  }
  return "ru";
}

function translate(language: UiLanguage, message: string): string {
  if (language === "ru" || !Object.hasOwn(messages, message)) return message;
  return messages[message as keyof typeof messages][language];
}

const LanguageContext = createContext<{ language: UiLanguage; setLanguage: (language: UiLanguage) => void }>({
  language: "ru",
  setLanguage: () => {},
});

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState(initialLanguage);
  useEffect(() => {
    document.documentElement.lang = language;
    document.title = translate(language, "EchoSign - Разговор на равных");
    document.querySelector('meta[name="description"]')?.setAttribute("content", translate(language,
      "Диалог жестами и текстом в ЦОНе, банке и больнице. Посмотрите пример общения на русском и кыргызском языках."));
  }, [language]);
  return <LanguageContext.Provider value={{ language, setLanguage }}>{children}</LanguageContext.Provider>;
}

export function useUiLanguage() {
  const { language, setLanguage } = useContext(LanguageContext);
  return { language, setLanguage, t: (message: string) => translate(language, message) };
}

export function LanguageSelect() {
  const { language, setLanguage, t } = useUiLanguage();
  return <select className="language-select" aria-label={t("Язык интерфейса")} value={language}
    onChange={(event) => {
      const next = event.target.value;
      if (!isLanguage(next)) return;
      setLanguage(next);
      const url = new URL(window.location.href);
      url.searchParams.set("lang", next);
      window.history.replaceState(window.history.state, "", url);
      try {
        localStorage.setItem(languageKey, next);
      } catch {
        // The current language still changes when storage is disabled.
      }
    }}>
    {Object.entries(languageNames).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}
  </select>;
}
