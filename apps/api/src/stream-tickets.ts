import type { Pool, PoolClient } from 'pg'
import { authorizationDigest, authorizedPrincipal, type Principal } from './auth.ts'
import { ApiError, type Clock, type Locale } from './contract.ts'
import { digest, token } from './credentials.ts'
import { transaction } from './database.ts'
import { accessibleSession, sessionView, type SessionView } from './sessions.ts'

const ticketLifetimeMs = 30_000
const ticketPattern = /^[A-Za-z0-9_-]{43}$/

export type StreamGrant = {
  role: 'operator' | 'mobile'
  session: SessionView
  bearerExpiresAt: number
  authorizationDigest: string
  principal: Principal
}

type TicketRow = {
  bearer_digest: string
  session_id: string
  expires_at: Date
}

function requireOpen(session: SessionView): void {
  if (session.endedAt !== null) throw new ApiError('SESSION_ENDED')
}

export class StreamTickets {
  private readonly pool: Pool
  private readonly clock: Clock

  constructor(pool: Pool, clock: Clock) {
    this.pool = pool
    this.clock = clock
  }

  async issue(header: string | undefined, sessionId: string) {
    const bearerDigest = authorizationDigest(header)
    return transaction(this.pool, async client => {
      const principal = await authorizedPrincipal(client, bearerDigest, this.clock())
      const row = await accessibleSession(client, principal, sessionId, true)
      const now = this.clock()
      requireOpen(sessionView(row, now))

      const expiresAt = Math.min(now + ticketLifetimeMs, row.expires_at.getTime(), principal.bearerExpiresAt.getTime())
      if (expiresAt <= now) throw new ApiError('UNAUTHENTICATED')

      const ticket = token()
      await client.query(
        `WITH expired AS (
           SELECT digest FROM echosign.stream_ticket WHERE expires_at <= $5
           ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
         ), removed AS (
           DELETE FROM echosign.stream_ticket t USING expired WHERE t.digest = expired.digest
         )
         INSERT INTO echosign.stream_ticket (digest, bearer_digest, session_id, expires_at) VALUES ($1, $2, $3, $4)`,
        [digest(ticket), bearerDigest, sessionId, new Date(expiresAt), new Date(now)],
      )
      return { ticket, expiresAt: new Date(expiresAt).toISOString() }
    })
  }

  async consume(ticket: string | null, sessionId: string): Promise<StreamGrant> {
    if (ticket === null || !ticketPattern.test(ticket)) throw new ApiError('UNAUTHENTICATED')
    const { rows: [used] } = await this.pool.query<TicketRow>(
      'DELETE FROM echosign.stream_ticket WHERE digest = $1 RETURNING bearer_digest, session_id, expires_at',
      [digest(ticket)],
    )
    if (!used || used.expires_at.getTime() <= this.clock()) throw new ApiError('UNAUTHENTICATED')
    if (used.session_id !== sessionId) throw new ApiError('NOT_FOUND')

    const principal = await authorizedPrincipal(this.pool, used.bearer_digest, this.clock())
    if (principal.role === 'reviewer') throw new ApiError('NOT_FOUND')
    const row = await accessibleSession(this.pool, principal, sessionId, false)
    const now = this.clock()
    const bearerExpiresAt = principal.bearerExpiresAt.getTime()
    if (used.expires_at.getTime() <= now || bearerExpiresAt <= now) throw new ApiError('UNAUTHENTICATED')

    const session = sessionView(row, now)
    requireOpen(session)
    return { role: principal.role, session, bearerExpiresAt, authorizationDigest: used.bearer_digest, principal }
  }

  async inspect(grant: StreamGrant): Promise<SessionView> {
    const row = await accessibleSession(this.pool, grant.principal, grant.session.id, false)
    const session = sessionView(row, this.clock())
    if (session.endedAt !== null) return session
    await this.reauthorize(this.pool, grant)
    return sessionView(row, this.clock())
  }

  async updateLocale(grant: StreamGrant, locale: Locale): Promise<SessionView> {
    return transaction(this.pool, async client => {
      const row = await accessibleSession(client, grant.principal, grant.session.id, true)
      requireOpen(sessionView(row, this.clock()))
      await this.reauthorize(client, grant)
      const now = this.clock()
      requireOpen(sessionView(row, now))

      const column = grant.role === 'operator' ? 'operator_locale' : 'mobile_locale'
      if (row[column] !== locale) {
        await client.query(`UPDATE echosign.counter_session SET ${column} = $2 WHERE id = $1`, [row.id, locale])
        row[column] = locale
      }
      return sessionView(row, now)
    })
  }

  private async reauthorize(db: Pool | PoolClient, grant: StreamGrant): Promise<void> {
    const now = this.clock()
    if (grant.bearerExpiresAt <= now) throw new ApiError('UNAUTHENTICATED')
    const current = await authorizedPrincipal(db, grant.authorizationDigest, now)
    const matches = current.role === 'mobile'
      ? current.sessionId === grant.session.id
      : grant.principal.role === 'operator' && current.loginId === grant.principal.loginId && current.id === grant.principal.id
    if (current.role !== grant.role || current.tenantId !== grant.principal.tenantId || !matches ||
        current.bearerExpiresAt.getTime() <= this.clock()) {
      throw new ApiError('UNAUTHENTICATED')
    }
  }
}
