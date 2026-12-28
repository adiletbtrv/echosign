import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { chromium } from "playwright-core";

const WebSocket = createRequire(new URL("../../api/package.json", import.meta.url))("ws");
const {
  SMOKE_API_ORIGIN: apiOrigin, SMOKE_WEB_ORIGIN: webOrigin, WEB_API_MODE: mode,
  AUTH_CROSS_SITE_REFRESH_COOKIE: crossSiteCookie, STAFF_EMAIL: email, STAFF_PASSWORD: password,
} = process.env;
assert.ok(apiOrigin && webOrigin && email && password, "Start this test with scripts/local.mjs --smoke.");
const protocol = "echosign.v1";

function post(path, { data, token } = {}) {
  const headers = {};
  if (data) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(new URL(path, apiOrigin), {
    method: "POST", headers, body: data && JSON.stringify(data), signal: AbortSignal.timeout(5000),
  });
}

function streamUrl(path, ticket) {
  const url = new URL(`${path}/stream`, apiOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("ticket", ticket);
  return url;
}

function eventQueue() {
  const events = [];
  const changes = new EventTarget();
  return {
    push(event) {
      events.push(event);
      changes.dispatchEvent(new Event("message"));
    },
    async next(type, matches = () => true) {
      const signal = AbortSignal.timeout(8000);
      for (;;) {
        const index = events.findIndex((event) => event.type === type && matches(event));
        if (index >= 0) return events.splice(index, 1)[0];
        await once(changes, "message", { signal });
      }
    },
  };
}

async function mobileStream(t, path, sessionId, token, cursor) {
  const response = await post(`${path}/stream-ticket`, { token });
  assert.equal(response.status, 200);
  const { ticket } = await response.json();
  const url = streamUrl(path, ticket);
  const socket = new WebSocket(url, protocol, { handshakeTimeout: 5000 });
  t.after(() => socket.terminate());
  const events = eventQueue();
  socket.on("message", (data) => events.push(JSON.parse(data.toString())));
  const closed = new Promise((resolve) => socket.once("close", resolve));
  await once(socket, "open", { signal: AbortSignal.timeout(5000) });
  assert.equal(socket.protocol, protocol);
  const ready = await events.next("session.ready");
  assert.equal(ready.payload.role, "mobile");
  function send(type, payload) {
    socket.send(JSON.stringify({ v: 1, id: randomUUID(), type, sessionId, payload }));
  }
  send("session.resume", { afterEventId: cursor });
  assert.equal((await events.next("session.resume.result")).payload.status, "ok");
  assert.equal((await events.next("session.state")).payload.session.status, "active");
  return { events, closed, url, send, disconnect: () => socket.terminate() };
}

async function rejectedUpgrade(url) {
  const socket = new WebSocket(url, protocol, { handshakeTimeout: 5000 });
  try {
    const [, response] = await once(socket, "unexpected-response", { signal: AbortSignal.timeout(5000) });
    response.resume();
    return response.statusCode;
  } finally {
    socket.on("error", () => {});
    socket.terminate();
  }
}

test("live operator login, QR pairing, dialogue, reconnect and close", { timeout: 60_000 }, async (t) => {
  for (const [origin, status] of [[webOrigin, 204], ["https://untrusted.example.test", 403]]) {
    const preflight = await fetch(`${apiOrigin}/v1/auth/login`, {
      method: "OPTIONS",
      headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(preflight.status, status);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), status === 204 ? origin : null);
    assert.equal(preflight.headers.get("Access-Control-Allow-Credentials"), status === 204 ? "true" : null);
  }

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: "ru-RU" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  // Retain the real browser socket so the test can sever the operator connection on demand.
  await page.addInitScript(() => {
    window.WebSocket = new Proxy(window.WebSocket, {
      construct(Transport, args) {
        const socket = new Transport(...args);
        if (args[1] === "echosign.v1") window.echosignSmokeSocket = socket;
        return socket;
      },
    });
  });
  const sent = eventQueue();
  const received = eventQueue();
  const connections = [];
  page.on("websocket", (socket) => {
    const url = new URL(socket.url());
    if (!url.pathname.endsWith("/stream")) return;
    connections.push(url);
    socket.on("framesent", ({ payload }) => sent.push(JSON.parse(payload.toString())));
    socket.on("framereceived", ({ payload }) => received.push(JSON.parse(payload.toString())));
  });

  const expectedApi = mode === "proxy" ? webOrigin : apiOrigin;
  const waitForPost = (path) => page.waitForResponse((response) =>
    response.url() === `${expectedApi}${path}` && response.request().method() === "POST");
  const login = page.getByRole("button", { name: "Войти", exact: true });
  const create = page.getByRole("button", { name: "Создать QR-сессию" });
  await page.goto(webOrigin);
  await page.getByRole("link", { name: "Войти", exact: true }).click();
  await page.getByLabel("Рабочая почта").fill(email);
  await page.getByLabel("Пароль").fill(password);
  const [loginResponse] = await Promise.all([waitForPost("/v1/auth/login"), login.click()]);
  assert.equal(loginResponse.status(), 200);
  const refreshCookie = async () => {
    const cookies = await context.cookies();
    const cookie = cookies.find((item) => item.name === "echosign_refresh");
    assert.ok(cookie?.httpOnly && cookie.secure);
    assert.equal(cookie.sameSite, crossSiteCookie === "true" ? "None" : "Strict");
    if (crossSiteCookie === "true") assert.ok(cookie.partitionKey);
    return cookie.value;
  };
  const firstCookie = await refreshCookie();
  await create.waitFor();
  const [refresh] = await Promise.all([waitForPost("/v1/auth/refresh"), page.reload()]);
  assert.equal(refresh.status(), 200);
  assert.ok(firstCookie !== await refreshCookie(), "Reload must rotate the browser's refresh cookie.");
  await create.waitFor();

  const history = page.getByRole("checkbox", { name: /Сохранить текст/ });
  assert.equal(await history.isChecked(), false);
  await history.check();
  const [created] = await Promise.all([waitForPost("/v1/sessions"), create.click()]);
  assert.equal(created.status(), 201);
  const { session, qr } = await created.json();
  const path = `/v1/sessions/${session.id}`;
  const qrImage = page.getByRole("img", { name: /QR-код для подключения/ });
  const before = await qrImage.getAttribute("src");
  assert.equal((await sent.next("session.resume")).payload.afterEventId, null);
  await page.getByText("Канал работает", { exact: true }).waitFor();

  const [rotated] = await Promise.all([
    waitForPost(`${path}/qr`), page.getByRole("button", { name: "Обновить QR-код" }).click(),
  ]);
  assert.equal(rotated.status(), 200);
  const replacement = (await rotated.json()).qr.payload.joinCode;
  assert.ok(replacement !== qr.payload.joinCode);
  await page.waitForFunction((previous) => {
    const image = document.querySelector("img[alt^='QR-код']");
    return image && image.getAttribute("src") !== previous;
  }, before);

  const join = (joinCode) => post("/v1/sessions/join", { data: { joinCode, locale: "ky", historyConsent: true } });
  const unavailable = async (code) => {
    const response = await join(code);
    assert.equal(response.status, 410);
    assert.equal((await response.json()).error.code, "QR_UNAVAILABLE");
  };
  await unavailable(qr.payload.joinCode);
  const joined = await join(replacement);
  assert.equal(joined.status, 200);
  const { accessToken } = await joined.json();
  await unavailable(replacement);
  await page.getByText("Клиент подключился", { exact: true }).waitFor();
  assert.equal(await qrImage.count(), 0);

  const mobile = await mobileStream(t, path, session.id, accessToken, null);
  assert.equal(await rejectedUpgrade(mobile.url), 401);
  mobile.send("landmarks.window", {
    seq: 1, captureStartMs: 1000, durationMs: 500, captureFormat: "mediapipe_hands_v1",
    frames: Array.from({ length: 15 }, () => ({ left: null, right: null })),
  });
  assert.equal((await mobile.events.next("translation.result")).payload.status, "no_hands");
  assert.equal((await received.next("translation.result")).payload.status, "no_hands");

  async function say(text) {
    await page.getByLabel("Ответ клиенту").fill(text);
    await page.getByRole("button", { name: "Отправить", exact: true }).click();
    await page.getByRole("log").getByText(text, { exact: true }).waitFor();
    return received.next("operator.message", (event) => event.payload.text === text);
  }
  const first = "Талон готов.";
  const operatorFirst = await say(first);
  const clientFirst = await mobile.events.next("operator.message");
  assert.equal(clientFirst.payload.text, first);
  mobile.disconnect();
  await mobile.closed;

  await page.evaluate(() => window.echosignSmokeSocket.close(4000, "Smoke reconnect"));
  const resumed = await sent.next("session.resume");
  assert.equal(resumed.payload.afterEventId, operatorFirst.id);
  await page.getByText("Канал работает", { exact: true }).waitFor();
  assert.equal(connections.length, 2);
  assert.equal(connections[1].host, new URL(expectedApi).host);
  assert.ok(connections[0].searchParams.get("ticket") !== connections[1].searchParams.get("ticket"));
  assert.equal(await page.getByRole("log").getByText(first, { exact: true }).count(), 1);

  const second = "Подойдите к окну три.";
  await say(second);
  const reconnected = await mobileStream(t, path, session.id, accessToken, clientFirst.id);
  assert.equal((await reconnected.events.next("operator.message")).payload.text, second);

  await page.getByRole("button", { name: "Покажите паспорт.", exact: true }).click();
  const reply = await reconnected.events.next("operator.message");
  assert.equal(reply.payload.source, "quick_phrase");
  assert.equal(reply.payload.locale, "ky");
  assert.equal(reply.payload.text, "Паспортуңузду көрсөтүңүз.");
  const saved = await fetch(new URL(path + "/messages", apiOrigin), {
    headers: { Authorization: "Bearer " + accessToken }, redirect: "error",
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get("cache-control"), "no-store");
  const { items } = await saved.json();
  assert.deepEqual(items.map((item) => item.text), [first, second, reply.payload.text]);
  await page.getByRole("log").getByText("Покажите паспорт.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Аналитика" }).click();
  await page.getByRole("table").waitFor();
  await page.getByText("Нет записей для проверки.").waitFor();
  await page.getByRole("button", { name: "Сессия", exact: true }).click();
  await page.getByRole("log").getByText(second, { exact: true }).waitFor();

  const [closed] = await Promise.all([
    waitForPost(`${path}/close`), page.getByRole("button", { name: "Закрыть сессию" }).click(),
  ]);
  assert.equal((await closed.json()).status, "closed");
  await page.getByText("Сессия закрыта", { exact: true }).waitFor();
  assert.equal((await reconnected.events.next("session.state")).payload.session.status, "closed");
  assert.equal(await reconnected.closed, 4001);

  const [logout] = await Promise.all([
    waitForPost("/v1/auth/logout"), page.getByRole("button", { name: "Выйти", exact: true }).click(),
  ]);
  assert.equal(logout.status(), 204);
  await login.waitFor();
  const cookies = await context.cookies();
  assert.ok(!cookies.some((cookie) => cookie.name === "echosign_refresh"));
});
