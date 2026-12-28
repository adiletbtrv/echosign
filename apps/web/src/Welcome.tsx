import { ParticleHand } from "./ParticleHand";
import { LanguageSelect, useUiLanguage } from "./i18n";
import { useState } from "react";
import { phrases, sectors } from "./phrases";
import type { Sector } from "./contracts";

export function Wordmark({ linked = true }: { linked?: boolean }) {
  const { t } = useUiLanguage();
  const name = <>
    <svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="4.4">
      <path d="M4 20v5" />
      <path d="M12 12v19" />
      <path d="M20 5v30" />
      <path d="M28 10v19" />
      <path d="M36 16v5" />
    </svg>
    EchoSign
  </>;
  return linked ? <a className="wordmark" href="#top" aria-label={t("EchoSign, на главную")}>{name}</a>
    : <div className="wordmark">{name}</div>;
}

export function ContrastButton({ active, toggle }: { active: boolean; toggle: () => void }) {
  const { t } = useUiLanguage();
  return <button type="button" className="button header-button contrast-toggle" aria-pressed={active}
    onClick={toggle} title={t("Высокий контраст")} aria-label={t("Высокий контраст")}>
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="9"/><path fill="currentColor" d="M12 3a9 9 0 0 1 0 18Z"/>
    </svg>
    <span>{t("Высокий контраст")}</span>
  </button>;
}

function Arrow({ diagonal = false }: { diagonal?: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round">
    <path d={diagonal ? "M5 19 19 5M6 5h13v13" : "M3 12h18m-8-8 8 8-8 8"} />
  </svg>;
}

const requests = {
  public_service: { question: "Как попасть в очередь?", reply: { ...phrases.public_service[1], en: "Please take a ticket." } },
  healthcare: { question: "Я к врачу. Что мне показать?", reply: { ...phrases.healthcare[1], en: "Please show your referral." } },
  banking: { question: "Что нужно для открытия счета?", reply: { ru: "Для открытия счета нужен паспорт.", ky: "Эсеп ачуу үчүн паспортуңуз керек.", en: "You need your passport to open an account." } },
};

function Sample() {
  const { t, language: uiLanguage } = useUiLanguage();
  const [sector, setSector] = useState<Sector>("public_service");
  const { question, reply } = requests[sector];
  const [sampleLanguage, setLanguage] = useState<"ru" | "ky" | "en" | null>(null);
  const language = sampleLanguage ?? uiLanguage;

  return <section className="sample-scene" aria-labelledby="demo-heading" id="demo" tabIndex={-1}>
    <div className="folio scene-grid">
      <div>
        <h2 id="demo-heading">{t("Пример диалога")}</h2>
        <p>{t("Выберите место и переключите язык ответа. Для этого примера камера и вход не нужны.")}</p>
        <div className="situations" role="group" aria-label={t("Место диалога")}>
          {(Object.keys(requests) as Sector[]).map(key => <button key={key} type="button"
            aria-pressed={sector === key} onClick={() => setSector(key)}>{t(sectors[key])}</button>)}
        </div>
      </div>
      <div className="exchange">
        <div className="exchange-top">
          <span>{t("Язык ответа")}</span>
          <div role="group" aria-label={t("Язык ответа")}>
            <button type="button" lang="ru" aria-pressed={language === "ru"} onClick={() => setLanguage("ru")}>Русский</button>
            <button type="button" lang="ky" aria-pressed={language === "ky"} onClick={() => setLanguage("ky")}>Кыргызча</button>
            <button type="button" lang="en" aria-pressed={language === "en"} onClick={() => setLanguage("en")}>English</button>
          </div>
        </div>
        <div className="lines" aria-live="polite" aria-atomic="true">
          <p key={question}><span>{t("Посетитель")}</span>{t(question)}</p>
          <p key={sector} data-alternate={reply[language === "ru" ? "ky" : "ru"]}>
            <span>{t("Оператор")}</span>
            <strong key={language} lang={language}>{reply[language]}</strong>
          </p>
        </div>
      </div>
    </div>
  </section>;
}

export function Welcome({ contrast, toggle }: { contrast: boolean; toggle: () => void }) {
  const { language, t } = useUiLanguage();
  return <div id="top" className="app-shell welcome" data-contrast={contrast ? "high" : "standard"}>
    <a className="skip-link" href="#main">{t("Перейти к содержимому")}</a>
    <header className="folio mast">
      <Wordmark />
      <nav aria-label={t("На странице")}>
        <a href="#how">{t("Как это работает")}</a>
        <a href="#demo">{t("Демо")}</a>
        <a href="#faq">{t("Вопросы")}</a>
      </nav>
      <div className="mast-actions">
        <LanguageSelect />
        <ContrastButton active={contrast} toggle={toggle} />
        <a className="staff-link" href="#login">{t("Войти")} <Arrow diagonal /></a>
      </div>
    </header>
    <main id="main" tabIndex={-1}>
      <section className="opening" aria-labelledby="headline">
        <div className="folio">
          <h1 id="headline">{t("Разговор")}<br/><span>{t("на равных")}</span></h1>
          <p>{t("EchoSign переводит отдельные жесты в текст. Сотрудник отвечает на русском или кыргызском языке.")}</p>
          <div className="hero-actions">
            <a className="try-link" href="#demo">
              <svg viewBox="0 0 20 20" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M4 3.7c0-1.4 1.5-2.1 2.6-1.4l10 6.3c1.1.7 1.1 2.1 0 2.8l-10 6.3C5.5 18.4 4 17.7 4 16.3Z"/></svg>
              {t("Смотреть демо")}
            </a>
            <a className="explain-link" href="#how">{t("Как это работает")} <Arrow /></a>
          </div>
        </div>
        <ParticleHand />
      </section>
      <Sample />
      <section id="how" className="folio editorial" aria-labelledby="how-heading" tabIndex={-1}>
        <h2 id="how-heading">{t("Как это работает")}</h2>
        <ol>
          <li><h3>{t("Подключитесь по QR-коду")}</h3><p>{t("Сотрудник открывает сессию. Посетитель сканирует разовый код в приложении EchoSign на Android.")}</p></li>
          <li><h3>{t("Задайте вопрос")}</h3><p>{t("Посетитель вводит текст или показывает знакомый сервису жест. Если жест не распознан, можно повторить его или написать сообщение.")}</p></li>
          <li><h3>{t("Прочитайте ответ")}</h3><p>{t("Сотрудник пишет ответ или выбирает готовую фразу. Посетитель видит ее на телефоне.")}</p></li>
        </ol>
      </section>
      <section id="faq" className="folio editorial" aria-labelledby="faq-heading" tabIndex={-1}>
        <h2 id="faq-heading">{t("Частые вопросы")}</h2>
        <div>
          <details><summary>{t("Нужна ли учетная запись?")}</summary><p>{t("Вход по рабочей почте нужен сотруднику. Посетителю достаточно приложения на Android и QR-кода от сотрудника.")}</p></details>
          <details><summary>{t("Какие жесты понимает EchoSign?")}</summary><p>{t("Пока доступен небольшой словарь отдельных жестов. Возможны ошибки, поэтому важные детали лучше уточнить текстом.")}</p>
            <a className="recordings" href={`https://echosign-gesture-check.vercel.app/?lang=${language}`} target="_blank" rel="noreferrer">{t("Проверить на записях")} <Arrow diagonal /></a></details>
          <details><summary>{t("Можно общаться без камеры?")}</summary><p>{t("Камера нужна для сканирования кода. После подключения можно вести диалог текстом, без распознавания жестов.")}</p></details>
        </div>
      </section>
    </main>
    <footer className="folio"><Wordmark/><a className="staff-link" href="#login">{t("Вход для сотрудников")} <Arrow diagonal /></a></footer>
  </div>;
}
