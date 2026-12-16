import { useEffect, useState } from "react";
import type { ZodType } from "zod";
import { api, ApiError } from "./api";
import { sectors } from "./phrases";
import { serverNow } from "./server-clock";
import { contribution, contributions, deck, overview, sample, signal, signals } from "./reports-contracts";
import type { Item, Page } from "./reports-contracts";

function useReport<T>(path: string, schema: ZodType<T>) {
  const [revision, refresh] = useState(0);
  const [result, set] = useState<{ path: string; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const request = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    void api.readReport(path, schema, request).then((data) => {
      if (!controller.signal.aborted) set({ path, revision, data });
    }).catch(() => {
      if (!controller.signal.aborted) set({ path, revision, error: "Данные недоступны. Проверьте связь и обновите список." });
    });
    return () => controller.abort();
  }, [path, revision, schema]);
  const current = result?.path === path && result.revision === revision ? result : undefined;
  return {
    data: current?.data,
    status: !current ? <p role="status">Загружаем...</p> : current.error && <p className="notice" role="alert">{current.error}</p>,
    reload: () => refresh((n) => n + 1),
  };
}

function period(days: number) {
  const now = serverNow();
  return { days, query: new URLSearchParams({
    from: new Date(now - days * 86400000).toISOString(), to: new Date(now).toISOString(),
  }).toString() };
}

function Summary() {
  const [range, setRange] = useState(() => period(7));
  const { data, status } = useReport("/v1/analytics/overview?" + range.query, overview);
  return <section className="panel">
    <div className="section-head">
      <h2>Работа стоек</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label>Период
          <select value={range.days} onChange={(event) => setRange(period(Number(event.target.value)))}>
            <option value="1">За сутки</option><option value="7">За 7 дней</option><option value="30">За 30 дней</option>
          </select>
        </label>
        <button className="button secondary" onClick={() => setRange(period(range.days))}>Обновить показатели</button>
      </div>
    </div>
    {status}
    {data && <>
      <dl className="metrics">
        <div><dt>Создано сессий</dt><dd>{data.sessionsCreated}</dd></div>
        <div><dt>С подключением</dt><dd>{data.sessionsJoined}</dd></div>
        <div><dt>Окон распознавания</dt><dd>{data.inferenceWindows}</dd></div>
        <div><dt>Без уверенного ответа</dt><dd>{data.uncertainWindows}</dd></div>
        <div><dt>Задержка p95</dt><dd>{data.p95InferenceMs === null ? "Нет данных" : data.p95InferenceMs + " мс"}</dd></div>
      </dl>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Статистика по стойкам">
        <table>
          <thead><tr><th>Стойка</th><th>Сессии</th><th>Подключения</th><th>Окна</th><th>Без ответа</th></tr></thead>
          <tbody>{data.bySector.map((row) => <tr key={row.sector}>
            <th scope="row">{sectors[row.sector]}</th><td>{row.sessionsCreated}</td><td>{row.sessionsJoined}</td>
            <td>{row.inferenceWindows}</td><td>{row.uncertainWindows}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </section>;
}

const chains = [[0,1,2,3,4],[0,5,6,7,8],[5,9,10,11,12],[9,13,14,15,16],[13,17,18,19,20],[17,0]];

function Preview({ item, children }: { item: Extract<Item, { phraseId: string }>; children: React.ReactNode }) {
  const { data, status, reload } = useReport("/v1/contributions/" + item.id + "/sample", sample);
  const catalog = useReport("/v1/phrase-cards?locale=ru&sector=" + item.sector, deck);
  const phrase = catalog.data?.cards.find((card) => card.sector === item.sector && card.id === item.phraseId);
  const [index, move] = useState(0);
  const [playing, play] = useState(false);
  useEffect(() => {
    if (!playing || !data) return;
    const timer = window.setInterval(() => move((frame) => (frame + 1) % data.frames.length), 1000 / 30);
    return () => window.clearInterval(timer);
  }, [playing, data]);
  if (!data) return <div>{status}<button className="button secondary" onClick={reload}>Загрузить заново</button></div>;
  const frame = data.frames[index];
  return <>
    <div className="sample">
      {phrase ? <p><strong>Ожидаемая фраза</strong><br />{phrase.text}</p> :
        <div>
          {catalog.status}
          {catalog.data && <p role="alert">Фразы нет в текущем словаре. Проверка приостановлена.</p>}
          <button className="button secondary" onClick={catalog.reload}>Обновить словарь</button>
        </div>}
      <svg viewBox="-0.1 -0.1 1.2 1.2" role="img" aria-label={frame.left || frame.right ? "Положение рук" : "В кадре нет рук"}>
        {[frame.left, frame.right].map((hand, side) => hand && <g key={side} stroke={side ? "var(--brand)" : "var(--ink)"} strokeWidth=".009">
          {chains.map((chain) => <polyline key={chain.join("-")} fill="none" points={chain.map((i) => hand[i].slice(0,2).join(",")).join(" ")} />)}
          {hand.map(([x,y], i) => <circle key={i} cx={x} cy={y} r=".009" fill="var(--paper)" />)}
        </g>)}
      </svg>
      <label>Кадр {index + 1} из {data.frames.length}
        <input type="range" min={0} max={data.frames.length - 1} value={index} onChange={(event) => { play(false); move(Number(event.target.value)); }} />
      </label>
      <button className="button secondary" onClick={() => play(!playing)}>{playing ? "Пауза" : "Воспроизвести"}</button>
    </div>
    {phrase && children}
  </>;
}

const endpoint = "/v1/analytics/uncertain-gestures";
const decisions = { valid_sample: "Одобрить", wrong_gesture: "Другой жест", low_quality: "Низкое качество", duplicate_sample: "Дубликат" };
const resolutions = { capture_example: "Нужен пример", out_of_scope: "Вне словаря", duplicate_signal: "Дубликат" };

function Review({ item, done }: { item: Item; done: () => void }) {
  const [open, toggle] = useState(false);
  const [busy, lock] = useState(false);
  const [error, report] = useState("");
  async function submit(reason: string) {
    if (busy) return;
    lock(true);
    report("");
    const { version, id } = item;
    try {
      if ("phraseId" in item) {
        await api.submitReview("/v1/contributions/" + id + "/review",
          { version, decision: reason === "valid_sample" ? "approved" : "rejected", reason }, contribution);
      } else {
        await api.submitReview(endpoint + "/" + id, { version, resolution: reason }, signal);
      }
      done();
    } catch (err) {
      report(err instanceof ApiError && [404, 409, 410].includes(err.status)
        ? "Запись изменилась или была отозвана. Обновите список."
        : "Не удалось сохранить решение. Обновите список и проверьте статус.");
    } finally {
      lock(false);
    }
  }
  const isSample = "phraseId" in item;
  const actions = <div className="queue-actions">
    {Object.entries(isSample ? decisions : resolutions).map(([key, label]) =>
      <button key={key} disabled={busy} className="button secondary" onClick={() => void submit(key)}>{label}</button>)}
  </div>;
  return <>
    {isSample ? <>
      <button className="button secondary justify-self-start" aria-expanded={open} onClick={() => toggle(!open)}>
        {open ? "Скрыть пример" : "Посмотреть пример"}
      </button>
      {open && <Preview item={item}>{actions}</Preview>}
    </> : actions}
    {error && <p className="notice" role="alert">{error}</p>}
  </>;
}

export function Reports({ samples, reviewer }: { samples: boolean; reviewer: boolean }) {
  const [cursor, setCursor] = useState("");
  const [message, announce] = useState("");
  const url = (samples ? "/v1/contributions?status=pending" : endpoint + "?status=open")
    + "&limit=10" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
  const { data, status, reload } = useReport<Page>(url, samples ? contributions : signals);
  function refresh(success: boolean) {
    setCursor("");
    reload();
    announce(success ? "Решение сохранено." : "");
  }
  return <div className="reports">
    {!samples && <Summary />}
    <section className="panel queue">
      <div className="section-head">
        <h2>{samples ? "Примеры на проверку" : "Жесты без уверенного ответа"}</h2>
        <button className="button secondary" onClick={() => refresh(false)}>Обновить список</button>
      </div>
      {!samples && <p className="muted">Открытые записи за последние 30 дней. Период отчета на этот список не влияет.</p>}
      {message && <p role="status">{message}</p>}
      {status}
      {data && data.items.length === 0 && <p>Нет записей для проверки.</p>}
      {data?.items.map((item) => <article key={item.id}>
        <h3>{sectors[item.sector]} · {"phraseId" in item ? item.phraseId : item.reason === "out_of_scope" ? "Вне словаря" : "Низкая уверенность"}</h3>
        <p className="muted">{new Date(item.createdAt).toLocaleString("ru-RU")}
          {"confidence" in item && " · " + item.locale.toUpperCase() + " · " + Math.round(100 * item.confidence) + "% · " + item.modelVersion}
        </p>
        {reviewer && <Review item={item} done={() => refresh(true)} />}
      </article>)}
      <div className="queue-actions">
        {cursor && <button className="button secondary" onClick={() => refresh(false)}>В начало</button>}
        {data?.nextCursor && <button className="button primary" onClick={() => setCursor(data.nextCursor ?? "")}>Следующие записи</button>}
      </div>
    </section>
  </div>;
}
