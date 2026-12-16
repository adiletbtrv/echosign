import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";

const viewports = [[320, 568], [390, 844], [768, 1024], [865, 650], [1280, 720], [1920, 1080]];

test("the particle canvas keeps navigation and sign-in controls reachable", { timeout: 60000 }, async (t) => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
  t.after(() => server.close());
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce" });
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
