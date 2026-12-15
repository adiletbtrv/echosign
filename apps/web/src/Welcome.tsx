import { useState } from "react";
import { phrases, sectors } from "./phrases";
import type { Locale, Sector } from "./contracts";

export function Wordmark() {
  return <a className="wordmark" href="#top" aria-label="EchoSign, на главную">
    <svg viewBox="0 0 52 46" width="47" height="42" aria-hidden="true">
      <path fill="currentColor" d="M20 1C8 1 1 8 1 18c0 5 2 9 6 12l-2 9 11-5C31 36 39 28 39 18 39 8 31 1 20 1Z"/>
      <path fill="var(--sun)" stroke="var(--sky)" strokeWidth="3" strokeLinejoin="round" d="M34 13c10 0 17 6 17 15 0 4-2 8-5 11l1 6-9-3c-12 2-21-4-21-14 0-9 7-15 17-15Z"/>
      <path d="M27 27h14m-14 6h8" fill="none" stroke="#102e2f" strokeWidth="2.7" strokeLinecap="round"/>
    </svg>
    EchoSign
  </a>;
}

export function ContrastButton({ active, toggle }: { active: boolean; toggle: () => void }) {
  return <button type="button" className="button header-button contrast-toggle" aria-pressed={active}
    onClick={toggle} title="Высокий контраст" aria-label="Высокий контраст">
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="9"/><path fill="currentColor" d="M12 3a9 9 0 0 1 0 18Z"/>
    </svg>
    <span>Высокий контраст</span>
  </button>;
}

function Arrow({ diagonal = false }: { diagonal?: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round">
    <path d={diagonal ? "M5 19 19 5M6 5h13v13" : "M3 12h18m-8-8 8 8-8 8"} />
  </svg>;
}

const requests = {
  public_service: { question: "Как попасть в очередь?", reply: phrases.public_service[1] },
  healthcare: { question: "Я к врачу. Что мне показать?", reply: phrases.healthcare[1] },
  banking: { question: "Что нужно для открытия счета?", reply: phrases.banking[0] },
};

function Sample() {
  const [sector, setSector] = useState<Sector>("public_service");
  const [language, setLanguage] = useState<Locale>("ru");
  const { question, reply } = requests[sector];

  return <section className="sample-scene" aria-labelledby="demo-heading" id="demo" tabIndex={-1}>
    <div className="folio scene-grid">
      <div>
        <h2 id="demo-heading">Пример диалога</h2>
        <p>Выберите место и переключите язык ответа. Для этого примера камера и вход не нужны.</p>
        <div className="situations" role="group" aria-label="Место диалога">
          {(Object.keys(requests) as Sector[]).map(key => <button key={key} type="button"
            aria-pressed={sector === key} onClick={() => setSector(key)}>{sectors[key]}</button>)}
        </div>
      </div>
      <div className="exchange">
        <div className="exchange-top">
          <span>Язык ответа</span>
          <div role="group" aria-label="Язык ответа">
            <button type="button" aria-pressed={language === "ru"} onClick={() => setLanguage("ru")}>Русский</button>
            <button type="button" lang="ky" aria-pressed={language === "ky"} onClick={() => setLanguage("ky")}>Кыргызча</button>
          </div>
        </div>
        <div className="lines" aria-live="polite" aria-atomic="true">
          <p><span>Посетитель</span>{question}</p>
          <p><span>Оператор</span><strong lang={language}>{reply[language]}</strong></p>
        </div>
      </div>
    </div>
  </section>;
}

export function Welcome({ contrast, toggle }: { contrast: boolean; toggle: () => void }) {
  return <div id="top" className="app-shell welcome" data-contrast={contrast ? "high" : "standard"}>
    <a className="skip-link" href="#main">Перейти к содержимому</a>
    <header className="folio mast">
      <Wordmark />
      <nav aria-label="На странице">
        <a href="#how">Как это работает</a>
        <a href="#demo">Демо</a>
        <a href="#faq">Вопросы</a>
      </nav>
      <div className="mast-actions">
        <ContrastButton active={contrast} toggle={toggle} />
        <a className="staff-link" href="#login">Войти <Arrow diagonal /></a>
      </div>
    </header>
    <main id="main" tabIndex={-1}>
      <section className="opening" aria-labelledby="headline">
        <div className="folio">
          <h1 id="headline">Разговор<br/><span>на равных<svg aria-hidden="true" viewBox="0 0 430 30" preserveAspectRatio="none">
            <path d="M2 23C88 2 245 -1 349 6c39 2 77 9 78 12C287 8 169 11 26 27l13-5-37 4Z" fill="currentColor"/>
            <path d="M23 29C126 11 274 6 395 16" stroke="currentColor" fill="none" strokeWidth="2"/>
          </svg></span></h1>
          <p>Посетитель показывает жест или пишет сообщение. Сотрудник отвечает текстом на русском или кыргызском языке.</p>
          <div className="hero-actions">
            <a className="try-link" href="#demo">
              <svg viewBox="0 0 20 20" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M4 3.7c0-1.4 1.5-2.1 2.6-1.4l10 6.3c1.1.7 1.1 2.1 0 2.8l-10 6.3C5.5 18.4 4 17.7 4 16.3Z"/></svg>
              Смотреть демо
            </a>
            <a className="explain-link" href="#how">Как это работает <Arrow /></a>
          </div>
        </div>
        <picture>
          <source media="(max-width: 760px)" srcSet="/ala-too-mobile.webp" />
          <img src="/ala-too.webp" alt="" fetchPriority="high" width="1923" height="818" />
        </picture>
      </section>
      <Sample />
      <section id="how" className="folio editorial" aria-labelledby="how-heading" tabIndex={-1}>
        <h2 id="how-heading">Как это работает</h2>
        <ol>
          <li><h3>Подключитесь по QR-коду</h3><p>Сотрудник открывает сессию. Посетитель сканирует разовый код в приложении EchoSign на Android.</p></li>
          <li><h3>Задайте вопрос</h3><p>Посетитель вводит текст или показывает знакомый сервису жест. Если жест не распознан, можно повторить его или написать сообщение.</p></li>
          <li><h3>Прочитайте ответ</h3><p>Сотрудник пишет ответ или выбирает готовую фразу. Посетитель видит ее на телефоне.</p></li>
        </ol>
      </section>
      <section id="faq" className="folio editorial" aria-labelledby="faq-heading" tabIndex={-1}>
        <h2 id="faq-heading">Частые вопросы</h2>
        <div>
          <details><summary>Нужна ли учетная запись?</summary><p>Вход по рабочей почте нужен сотруднику. Посетителю достаточно приложения на Android и QR-кода от сотрудника.</p></details>
          <details><summary>Какие жесты понимает EchoSign?</summary><p>Пока доступен небольшой словарь отдельных жестов. Возможны ошибки, поэтому важные детали лучше уточнить текстом.</p>
            <a className="recordings" href="https://echosign-gesture-check.vercel.app/" target="_blank" rel="noreferrer">Проверить на записях <Arrow diagonal /></a></details>
          <details><summary>Можно общаться без камеры?</summary><p>Камера нужна для сканирования кода. После подключения можно вести диалог текстом, без распознавания жестов.</p></details>
        </div>
      </section>
    </main>
    <footer className="folio"><Wordmark/><a className="staff-link" href="#login">Вход для сотрудников <Arrow diagonal /></a></footer>
  </div>;
}
