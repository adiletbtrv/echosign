import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import { ApiError } from './contract.ts'

function encrypt(key: Buffer, scope: string, payload: unknown): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(scope))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext])
}

function decrypt<T>(key: Buffer, scope: string, record: Buffer): T {
  const decipher = createDecipheriv('aes-256-gcm', key, record.subarray(0, 12))
  decipher.setAAD(Buffer.from(scope))
  decipher.setAuthTag(record.subarray(12, 28))
  return JSON.parse(Buffer.concat([decipher.update(record.subarray(28)), decipher.final()]).toString()) as T
}

export async function idempotent<T>(
  client: PoolClient,
  key: Buffer,
  scope: string,
  fingerprint: string,
  clock: () => number,
  write: () => Promise<T>,
): Promise<T> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [scope])
  const now = clock()
  const { rows: [existing] } = await client.query<{ fingerprint: string; response: Buffer }>(
    'SELECT fingerprint, response FROM echosign.idempotency WHERE scope = $1 AND expires_at > $2',
    [scope, new Date(now)],
  )
  if (existing) {
    if (fingerprint !== existing.fingerprint) throw new ApiError('CONFLICT')
    return decrypt<T>(key, scope, existing.response)
  }

  const response = await write()
  await client.query(
    `INSERT INTO echosign.idempotency (scope, fingerprint, response, expires_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (scope) DO UPDATE
     SET fingerprint = excluded.fingerprint, response = excluded.response, expires_at = excluded.expires_at`,
    [scope, fingerprint, encrypt(key, scope, response), new Date(clock() + 24 * 60 * 60_000)],
  )
  return response
}
