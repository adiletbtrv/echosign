import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";

const viewports = [[320, 568], [390, 844], [768, 1024], [865, 650], [1280, 720], [1920, 1080]];

test("the language selector works on landing and sign-in at 320px", { timeout: 60000 }, async (t) => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
  t.after(() => server.close());
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "ru-RU", viewport: { width: 320, height: 568 } });
  await page.route("**/v1/auth/refresh", (route) => route.fulfill({ status: 401 }));
  await page.goto(`${origin}/?lang=en`);
  await page.getByRole("heading", { name: "Sample conversation" }).waitFor({ state: "attached" });
  const language = page.getByRole("combobox");
  assert.equal(await language.inputValue(), "en");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.goto(`${origin}/?lang=en#login`);
  await page.getByRole("heading", { name: "Sign in to EchoSign" }).waitFor();
  await page.getByLabel("Work email").fill("operator@example.test");
  await language.selectOption("ky");
  const email = page.getByLabel("Жумуш электрондук почтасы");
  assert.equal(await email.inputValue(), "operator@example.test");
  assert.equal(await page.locator("html").getAttribute("lang"), "ky");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.goto(`${origin}/#login`);
  await email.waitFor();
  await language.selectOption("ru");
  await page.getByLabel("Рабочая почта").waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"), "ru");
});

test("the particle canvas keeps navigation and sign-in controls reachable", { timeout: 60000 }, async (t) => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
  t.after(() => server.close());
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "ru-RU", reducedMotion: "reduce" });
  await page.route("**/v1/auth/refresh", (route) => route.fulfill({ status: 401 }));
  await page.route("**/v1/auth/login", (route) => route.fulfill({ status: 401 }));
  await page.goto("http://127.0.0.1:" + address.port);
  const hand = page.getByRole("button", { name: "Собрать частицы" });
  await hand.waitFor();
  await page.evaluate(() => document.fonts.ready);

  for (const [width, height] of viewports) {
    await page.setViewportSize({ width, height });
    const links = page.locator(".hero-actions a");
    assert.equal(await links.count(), 2);
    for (const link of await links.all()) {
      // A center click misses a canvas covering just the arrow at the right edge.
      const box = await link.boundingBox();
      assert.ok(box && box.width > 0);
      await link.click({ trial: true, position: { x: box.width - 6, y: box.height / 2 }, timeout: 3000 });
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }

  await page.getByRole("link", { name: "Войти", exact: true }).click();
  const email = page.getByLabel("Рабочая почта");
  await email.waitFor();
  await hand.waitFor();
  assert.ok(await email.evaluate((input) => input === document.activeElement));
  const submit = page.getByRole("button", { name: "Войти", exact: true });
  for (const [width, height] of viewports) {
    await page.setViewportSize({ width, height });
    const box = await submit.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= height, "Sign-in button at " + width);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await submit.click({ trial: true, timeout: 3000 });
  }

  await page.getByLabel("Пароль", { exact: true }).fill("example");
  await page.getByRole("button", { name: "Показать символы" }).click();
  await hand.click();
  await page.getByRole("button", { name: "Скрыть символы" }).click();
  assert.equal(await page.getByLabel("Пароль", { exact: true }).inputValue(), "example");
  assert.match(await page.locator("#hand-keys").innerText(), /Ладонь/);

  await page.setViewportSize({ width: 320, height: 568 });
  await email.fill("operator@example.test");
  await submit.click();
  await page.getByRole("alert").waitFor();
  const retry = await submit.boundingBox();
  assert.ok(retry && retry.y + retry.height <= 568);
});

test("a one-finger drag keeps the pose under touch on both mobile surfaces", { timeout: 60000 }, async (t) => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
  t.after(() => server.close());
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "ru-RU", isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  await page.route("**/v1/auth/refresh", (route) => route.fulfill({ status: 401 }));
  const client = await page.context().newCDPSession(page);
  for (const route of ["/", "/#login"]) {
    await page.goto("http://127.0.0.1:" + address.port + route);
    const hand = page.getByRole("button", { name: "Собрать частицы" });
    await hand.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await hand.scrollIntoViewIfNeeded();
    const box = await hand.boundingBox();
    assert.ok(box);
    const y = await page.evaluate(() => document.documentElement.scrollTop);
    const touch = (type, dx, dy) => client.send("Input.dispatchTouchEvent", {
      type, touchPoints: type === "touchEnd" ? [] : [
        { x: box.x + box.width / 2 + dx, y: box.y + box.height / 2 + dy },
      ],
    });
    await touch("touchStart", 0, 0);
    for (let i = 1; i <= 10; i++) await touch("touchMove", 5 * i, -10 * i);
    assert.match(await hand.getAttribute("aria-describedby"), /hand-keys/);
    assert.match(await page.locator("#hand-keys").textContent(), /^Ладонь/);
    await touch("touchEnd");
    assert.equal(await page.evaluate(() => document.documentElement.scrollTop), y);
    await hand.tap();
    assert.match(await page.locator("#hand-keys").textContent(), /^Один/);
  }
});
