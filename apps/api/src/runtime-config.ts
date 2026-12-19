import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import type { PoolConfig } from 'pg'

export const DATABASE_CONNECTION_TIMEOUT_MS = 5_000

export function parseTrustProxy(raw: string | undefined): boolean | string {
  const value = raw?.trim()
  if (!value || value === 'false') return false
  if (value === 'true') return true
  const entries = value.split(',').map(entry => entry.trim())
  const valid = entries.every(entry => {
    const [address, prefix, extra] = entry.split('/')
    const family = isIP(address ?? '')
    return family !== 0 && extra === undefined &&
      (prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128)))
  })
  if (valid) return entries.join(',')
  throw new Error('Set TRUST_PROXY to false, true, or a comma-separated list of trusted IP addresses or CIDRs.')
}

export function parseDatabaseSsl(env: Readonly<Record<string, string | undefined>>): PoolConfig['ssl'] {
  const caValue = env.DATABASE_SSL_CA?.trim()
  const rejectRaw = env.DATABASE_SSL_REJECT_UNAUTHORIZED?.trim()

  if (rejectRaw && rejectRaw !== 'true' && rejectRaw !== 'false') {
    throw new Error('Set DATABASE_SSL_REJECT_UNAUTHORIZED to true or false.')
  }
  if (caValue && rejectRaw === 'false') {
    throw new Error('Cannot disable TLS verification when DATABASE_SSL_CA is set.')
  }
  if ((caValue || rejectRaw) && env.DATABASE_URL) {
    const url = URL.parse(env.DATABASE_URL)
    if (!url) throw new Error('Set DATABASE_URL to a valid PostgreSQL connection URL.')
    if (['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert'].some(key => url.searchParams.has(key))) {
      throw new Error('Configure PostgreSQL TLS through DATABASE_SSL variables or DATABASE_URL, not both.')
    }
  }
  if (caValue) {
    const ca = caValue.includes('-----BEGIN') ? caValue : readFileSync(caValue, 'utf8')
    return { ca, rejectUnauthorized: true }
  }
  if (rejectRaw === 'false') {
    // Development opt-out. Use verified TLS on staging and production.
    return { rejectUnauthorized: false }
  }
  return rejectRaw === 'true' ? { rejectUnauthorized: true } : undefined
}
