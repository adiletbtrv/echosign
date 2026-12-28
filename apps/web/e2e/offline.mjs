import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";

test("offline launch never shows a cached console or personal data", { timeout: 60000 }, async (t) => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
  t.after(() => server.close());
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: "ru-RU" });
  const page = await context.newPage();
  const id = "11111111-1111-4111-8111-111111111111";
  await page.addInitScript(() => window.localStorage.setItem("echosign:auth-version", "previous-login"));
  await page.route("**/v1/auth/refresh", (route) => route.fulfill({ json: {
    accessToken: "a".repeat(32), expiresAt: new Date(Date.now() + 300000).toISOString(),
    user: { id, tenantId: id, role: "operator" },
  } }));
  await page.goto(origin);
  await page.getByRole("heading", { name: "Консоль оператора" }).waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  await page.reload();
  await page.getByRole("link", { name: "Повторить попытку" }).waitFor();
  assert.equal(await page.getByText("Консоль оператора").count(), 0);
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  await context.setOffline(false);
  await page.getByRole("link").click();
  await page.getByRole("heading", { name: "Консоль оператора" }).waitFor();
});
