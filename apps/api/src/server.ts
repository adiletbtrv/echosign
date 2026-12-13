import { Pool } from 'pg'
import { buildApp } from './app.ts'
import { createInference } from './inference.ts'
import { DATABASE_CONNECTION_TIMEOUT_MS, parseDatabaseSsl, parseTrustProxy } from './runtime-config.ts'

const { DATABASE_URL, QR_REPLAY_KEY, INFERENCE_READY_URL, INFERENCE_URL, AUTH_ALLOWED_ORIGINS, HOST, PORT } = process.env

if (!DATABASE_URL || !QR_REPLAY_KEY || !/^[a-f\d]{64}$/i.test(QR_REPLAY_KEY)) {
  throw new Error('Set DATABASE_URL and QR_REPLAY_KEY (64 hexadecimal characters).')
}

const trustProxy = parseTrustProxy(process.env.TRUST_PROXY)
const ssl = parseDatabaseSsl(process.env)
const pool = new Pool({
  connectionString: DATABASE_URL,
  connectionTimeoutMillis: DATABASE_CONNECTION_TIMEOUT_MS,
  statement_timeout: 5_000,
  ssl,
})
pool.on('error', () => process.stderr.write('Idle database connection lost.\n'))

const app = buildApp({
  pool,
  replayKey: Buffer.from(QR_REPLAY_KEY, 'hex'),
  allowedOrigins: AUTH_ALLOWED_ORIGINS?.split(',').map(origin => origin.trim()) ?? [],
  crossSiteRefreshCookie: process.env.AUTH_CROSS_SITE_REFRESH_COOKIE === 'true',
  trustProxy,
  inference: INFERENCE_URL ? createInference(INFERENCE_URL) : undefined,
  inferenceReady: async () => {
    if (!INFERENCE_URL || !INFERENCE_READY_URL) return false
    const response = await fetch(INFERENCE_READY_URL, { signal: AbortSignal.timeout(2_000), redirect: 'error' })
    await response.body?.cancel()
    return response.ok
  },
})

app.addHook('onClose', () => pool.end())

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { void app.close() })
}

try {
  const address = await app.listen({ host: HOST ?? '127.0.0.1', port: Number(PORT ?? 3000) })
  process.stdout.write(`EchoSign API listening at ${address}\n`)
} catch {
  process.stderr.write('EchoSign API could not start.\n')
  await app.close()
  process.exitCode = 1
}
