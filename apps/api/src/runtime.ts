import { Pool } from 'pg'
import { buildApp } from './app.ts'
import { createInference, inferenceHeaders } from './inference.ts'
import { DATABASE_CONNECTION_TIMEOUT_MS, parseDatabaseSsl, parseTrustProxy } from './runtime-config.ts'

const { DATABASE_URL, QR_REPLAY_KEY, INFERENCE_READY_URL, INFERENCE_URL, INFERENCE_KEY, AUTH_ALLOWED_ORIGINS } = process.env

if (!DATABASE_URL || !QR_REPLAY_KEY || !/^[a-f\d]{64}$/i.test(QR_REPLAY_KEY)) {
  throw new Error('Set DATABASE_URL and QR_REPLAY_KEY (64 hexadecimal characters).')
}

const trustProxy = parseTrustProxy(process.env.TRUST_PROXY)
const ssl = parseDatabaseSsl(process.env)
const pool = new Pool({
  connectionString: DATABASE_URL,
  ...(process.env.VERCEL ? { max: 3, idleTimeoutMillis: 5_000 } : {}),
  connectionTimeoutMillis: DATABASE_CONNECTION_TIMEOUT_MS,
  statement_timeout: 5_000,
  ssl,
})
pool.on('error', () => process.stderr.write('Idle database connection lost.\n'))

export const app = buildApp({
  pool,
  distributedStreams: process.env.STREAM_RELAY === 'true' || process.env.VERCEL === '1',
  replayKey: Buffer.from(QR_REPLAY_KEY, 'hex'),
  allowedOrigins: AUTH_ALLOWED_ORIGINS?.split(',').map(origin => origin.trim()) ?? [],
  crossSiteRefreshCookie: process.env.AUTH_CROSS_SITE_REFRESH_COOKIE === 'true',
  trustProxy,
  inference: INFERENCE_URL ? createInference(INFERENCE_URL, INFERENCE_KEY) : undefined,
  inferenceReady: async () => {
    if (!INFERENCE_URL || !INFERENCE_READY_URL) return false
    const response = await fetch(INFERENCE_READY_URL, {
      headers: inferenceHeaders(INFERENCE_READY_URL, INFERENCE_KEY),
      signal: AbortSignal.timeout(5_000), redirect: 'error',
    })
    await response.body?.cancel()
    return response.ok
  },
})

app.addHook('onClose', () => pool.end())
