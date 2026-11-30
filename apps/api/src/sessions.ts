import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { Principal } from './auth.ts'
import { ApiError, type Clock, type CreateBody, type JoinBody, type Locale, type Sector } from './contract.ts'
import { digest, token } from './credentials.ts'
import { transaction } from './database.ts'
import { idempotent } from './idempotency.ts'

const sessionLifetime = 30 * 60_000
const qrLifetime = 60_000

type SessionRow = {
  id: string
  sector: Sector
  operator_locale: Locale
  mobile_locale: Locale | null
  operator_history: boolean
  mobile_history: boolean
  created_at: Date
  expires_at: Date
  qr_expires_at: Date
  closed_at: Date | null
}

export function sessionView(row: SessionRow, now: number) {
  const expired = row.expires_at.getTime() <= now
  const status = row.closed_at ? 'closed' : expired ? 'expired' : row.mobile_locale ? 'active' : 'waiting'
  const endedAt = row.closed_at ?? (expired ? row.expires_at : null)
  return {
    id: row.id,
    sector: row.sector,
    status,
    operatorLocale: row.operator_locale,
    mobileLocale: row.mobile_locale,
    historyEnabled: row.operator_history && row.mobile_history,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    endedAt: endedAt?.toISOString() ?? null,
  }
}

export type SessionView = ReturnType<typeof sessionView>

function newQr(now: number, deadline: number) {
  return {
    payload: { v: 1, joinCode: token(16) },
    expiresAt: new Date(Math.min(now + qrLifetime, deadline)).toISOString(),
  }
}

export async function accessibleSession(db: Pool | PoolClient, principal: Principal, id: string, lock: boolean) {
  if (principal.role === 'reviewer' || (principal.role === 'mobile' && principal.sessionId !== id)) {
    throw new ApiError('NOT_FOUND')
  }
  const operatorId = principal.role === 'operator' ? principal.id : null
  const { rows: [row] } = await db.query<SessionRow>(
    `SELECT * FROM echosign.counter_session
     WHERE id = $1 AND tenant_id = $2 AND ($3::uuid IS NULL OR operator_id = $3)
     ${lock ? 'FOR UPDATE' : ''}`,
    [id, principal.tenantId, operatorId],
  )
  if (!row) throw new ApiError('NOT_FOUND')
  return row
}

export class Sessions {
  private readonly pool: Pool
  private readonly replayKey: Buffer
  private readonly clock: Clock

  constructor(pool: Pool, replayKey: Buffer, clock: Clock) {
    this.pool = pool
    this.replayKey = replayKey
    this.clock = clock
  }

  async create(principal: Principal, key: string, input: CreateBody) {
    if (principal.role !== 'operator') throw new ApiError('FORBIDDEN')
    const scope = `${principal.tenantId}:${principal.id}:create:${key}`
    return transaction(this.pool, client => idempotent(
      client, this.replayKey, scope, JSON.stringify(input), this.clock, async () => {
        const now = this.clock()
        const deadline = now + sessionLifetime
        const qr = newQr(now, deadline)
        const { rows: [row] } = await client.query<SessionRow>(
          `INSERT INTO echosign.counter_session
           (id, tenant_id, operator_id, sector, operator_locale, operator_history, qr_digest, qr_expires_at,
            created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *`,
          [randomUUID(), principal.tenantId, principal.id, input.sector, input.operatorLocale,
            input.historyRequested, digest(qr.payload.joinCode), qr.expiresAt, new Date(now), new Date(deadline)],
        )
        if (!row) throw new ApiError('INTERNAL_ERROR')
        return { session: sessionView(row, now), qr }
      },
    ))
  }

  async rotate(principal: Principal, id: string, key: string) {
    if (principal.role !== 'operator') throw new ApiError('NOT_FOUND')
    const scope = `${principal.tenantId}:${principal.id}:rotate:${id}:${key}`
    return transaction(this.pool, client => idempotent(
      client, this.replayKey, scope, '', this.clock, async () => {
        const row = await accessibleSession(client, principal, id, true)
        const now = this.clock()
        const session = sessionView(row, now)
        if (session.status === 'closed' || session.status === 'expired') throw new ApiError('SESSION_ENDED')
        if (session.status !== 'waiting') throw new ApiError('CONFLICT')
        const qr = newQr(now, row.expires_at.getTime())
        await client.query(
          'UPDATE echosign.counter_session SET qr_digest = $2, qr_expires_at = $3 WHERE id = $1',
          [id, digest(qr.payload.joinCode), qr.expiresAt],
        )
        return { session, qr }
      },
    ))
  }

  async join(input: JoinBody) {
    return transaction(this.pool, async client => {
      const { rows: [row] } = await client.query<SessionRow>(
        'SELECT * FROM echosign.counter_session WHERE qr_digest = $1 FOR UPDATE',
        [digest(input.joinCode)],
      )
      const now = this.clock()
      if (!row || row.qr_expires_at.getTime() <= now) throw new ApiError('QR_UNAVAILABLE')
      const accessToken = token()
      const { rows: [paired] } = await client.query<SessionRow>(
        `UPDATE echosign.counter_session
         SET qr_digest = NULL, mobile_digest = $2, mobile_locale = $3, mobile_history = $4
         WHERE id = $1 RETURNING *`,
        [row.id, digest(accessToken), input.locale, input.historyConsent],
      )
      if (!paired) throw new ApiError('INTERNAL_ERROR')
      return { accessToken, expiresAt: paired.expires_at.toISOString(), session: sessionView(paired, now) }
    })
  }

  async get(principal: Principal, id: string) {
    const row = await accessibleSession(this.pool, principal, id, false)
    return sessionView(row, this.clock())
  }

  async close(principal: Principal, id: string) {
    return transaction(this.pool, async client => {
      const row = await accessibleSession(client, principal, id, true)
      const now = this.clock()
      const current = sessionView(row, now)
      if (current.endedAt) return current

      row.closed_at = new Date(now)
      await client.query(
        'UPDATE echosign.counter_session SET closed_at = $2, qr_digest = NULL WHERE id = $1',
        [id, row.closed_at],
      )
      return sessionView(row, now)
    })
  }
}
