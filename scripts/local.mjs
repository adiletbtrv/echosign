import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (args.length > 1 || args.some((arg) => !["--smoke", "--api-test"].includes(arg))) {
  throw new Error("Usage: node --env-file-if-exists=.env scripts/local.mjs [--smoke|--api-test]");
}
const [mode] = args;
const pg = Number(process.env.PG_PORT || 55432);
const apiPort = Number(process.env.API_PORT || 3000);
const webPort = Number(process.env.WEB_PORT || 5173);
const webHost = process.env.WEB_HOST || "127.0.0.1";
const webApiMode = process.env.WEB_API_MODE || "direct";
const crossSiteCookie = process.env.AUTH_CROSS_SITE_REFRESH_COOKIE || "false";
if ([pg, apiPort, webPort].some((port) => !Number.isInteger(port) || port < 1024 || port > 65535) ||
    new Set([pg, apiPort, webPort]).size !== 3 ||
    !["127.0.0.1", "localhost"].includes(webHost) ||
    !["direct", "proxy"].includes(webApiMode) || !["true", "false"].includes(crossSiteCookie)) {
  throw new Error("Use three distinct unprivileged ports, a loopback Web host, and valid mode/cookie settings.");
}

const apiDir = fileURLToPath(new URL("../apps/api/", import.meta.url));
const webDir = fileURLToPath(new URL("../apps/web/", import.meta.url));
const apiOrigin = `http://127.0.0.1:${apiPort}`;
const webOrigin = `http://${webHost}:${webPort}`;
const databasePassword = randomBytes(24).toString("hex");
const runtimePassword = randomBytes(24).toString("hex");
const runtimeUrl = `postgresql://echosign_api:${runtimePassword}@127.0.0.1:${pg}/postgres`;
const databaseUrl = `postgresql://echosign_local:${databasePassword}@127.0.0.1:${pg}/postgres`;
const email = process.env.STAFF_EMAIL || "operator@example.test";
const password = process.env.STAFF_PASSWORD || randomBytes(18).toString("base64url");
const work = await mkdtemp(join(tmpdir(), "echosign-"));
const data = join(work, "db");
const passwordFile = join(work, "pg-password");
const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => shutdown.abort());
const stopped = new Promise((resolve) => shutdown.signal.addEventListener("abort", resolve, { once: true }));

function launch(command, args, options = {}) {
  const child = spawn(command, args, { stdio: "inherit", ...options });
  const done = new Promise((resolve) => {
    child.once("error", (error) => resolve(error.message));
    child.once("exit", (code, signal) => resolve(code === 0 ? null : `exit ${code ?? signal}`));
  });
  return { child, done, command };
}

function postgres(command, args, options) {
  const binary = process.env.PG_BIN
    ? join(process.env.PG_BIN, process.platform === "win32" ? `${command}.exe` : command)
    : command;
  return launch(binary, args, options);
}

function node(args, cwd, env = {}) {
  return launch(process.execPath, args, { cwd, env: { ...process.env, ...env } });
}

async function checked(process) {
  const failure = await process.done;
  if (failure) throw new Error(`${process.command}: ${failure}`);
}

async function ready(process, probe) {
  const startup = async () => {
    for (let attempt = 0; attempt < 120; attempt++) {
      shutdown.signal.throwIfAborted();
      if (await probe()) return;
      await delay(250, undefined, { signal: shutdown.signal });
    }
    throw new Error(`${process.command} did not become ready.`);
  };
  await Promise.race([startup(), process.done.then((failure) => {
    throw new Error(`${process.command} stopped: ${failure ?? "exit 0"}`);
  })]);
}

async function health(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

let database;
let api;
let web;
let task;
try {
  await writeFile(passwordFile, databasePassword, { mode: 0o600 });
  await checked(postgres("initdb", ["-D", data, "-U", "echosign_local", "-A", "scram-sha-256",
    "--no-locale", "-E", "UTF8", "--pwfile", passwordFile]));
  await rm(passwordFile);
  database = postgres("postgres", ["-D", data, "-h", "127.0.0.1", "-p", String(pg), "-c", "unix_socket_directories="]);
  await ready(database, async () => {
    const probe = postgres("pg_isready", ["-q", "-h", "127.0.0.1", "-p", String(pg), "-U", "echosign_local", "-d", "postgres"], {
      stdio: "ignore",
    });
    return await probe.done === null;
  });
  await checked(postgres("psql", ["-h", "127.0.0.1", "-p", String(pg), "-U", "echosign_local", "-d", "postgres",
    "-X", "-w", "-v", "ON_ERROR_STOP=1", "-f", "migrations/001_session_core.sql", "-f", "migrations/002_stream_tickets.sql",
    "-f", "migrations/003_mvp_operations.sql", "-f", "scripts/setup-staging-role.sql", "-f", "scripts/local-role-password.sql"], {
    cwd: apiDir, env: { ...process.env, PGPASSWORD: databasePassword, ECHOSIGN_LOCAL_ROLE_PASSWORD: runtimePassword },
  }));

  if (mode === "--api-test") {
    task = node(["--test", "test/*.test.ts"], apiDir, {
      TEST_DATABASE_URL: databaseUrl, RESTRICTED_TEST_DATABASE_URL: runtimeUrl,
    });
    await Promise.race([checked(task), stopped]);
  } else {
    await checked(node(["src/provision-staff.ts"], apiDir, {
      DATABASE_URL: databaseUrl, STAFF_TENANT_ID: randomUUID(), STAFF_EMAIL: email,
      STAFF_PASSWORD: password, STAFF_ROLE: "operator",
    }));
    api = node(["src/server.ts"], apiDir, {
      HOST: "127.0.0.1", PORT: String(apiPort), DATABASE_URL: runtimeUrl,
      QR_REPLAY_KEY: randomBytes(32).toString("hex"), AUTH_ALLOWED_ORIGINS: webOrigin,
      AUTH_CROSS_SITE_REFRESH_COOKIE: crossSiteCookie,
    });
    await ready(api, () => health(`${apiOrigin}/health`));
    web = node(["node_modules/vite/bin/vite.js", "--host", webHost, "--port", String(webPort), "--strictPort", "--bypass-lock"], webDir, {
      ECHOSIGN_API_ORIGIN: apiOrigin,
      ECHOSIGN_VITE_CACHE_DIR: join(work, "vite"),
      VITE_API_ORIGIN: webApiMode === "direct" ? apiOrigin : "",
    });
    await ready(web, () => health(webOrigin));

    if (mode === "--smoke") {
      task = node(["--test", "e2e/live.mjs"], webDir, {
        SMOKE_API_ORIGIN: apiOrigin, SMOKE_WEB_ORIGIN: webOrigin, WEB_API_MODE: webApiMode,
        AUTH_CROSS_SITE_REFRESH_COOKIE: crossSiteCookie, STAFF_EMAIL: email, STAFF_PASSWORD: password,
      });
      await Promise.race([checked(task), stopped]);
    } else {
      console.log(`EchoSign Web: ${webOrigin}\nEchoSign API: ${apiOrigin}\nLocal login: ${email} / ${password}`);
      await Promise.race([checked(api), checked(web), checked(database), stopped]);
    }
  }
} catch (error) {
  if (!shutdown.signal.aborted) {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  shutdown.abort();
  for (const process of [task, web, api]) process?.child.kill();
  await Promise.all([task?.done, web?.done, api?.done]);
  if (database) {
    const stop = postgres("pg_ctl", ["-D", data, "-m", "fast", "-w", "-t", "15", "stop"], { stdio: "ignore" });
    if (await stop.done) database.child.kill();
    await database.done;
  }
  await rm(work, { recursive: true, force: true, maxRetries: 5 });
}
