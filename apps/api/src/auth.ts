import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { ApiError, type Clock, type LoginBody } from './contract.ts'
import { digest, token, verifyPassword } from './credentials.ts'
import { transaction } from './database.ts'

const accessLifetime = 15 * 60_000
const loginLifetime = 8 * 60 * 60_000
const refreshCookie = 'echosign_refresh'
const tokenPattern = /^[A-Za-z0-9_-]{43}$/

type StaffRole = 'operator' | 'reviewer'
type Staff = { id: string; tenantId: string; role: StaffRole }
type StaffPrincipal = Staff & { loginId: string }
type MobilePrincipal = { role: 'mobile'; tenantId: string; sessionId: string }
export type Principal = StaffPrincipal | MobilePrincipal
export type AuthorizedPrincipal = Principal & { bearerExpiresAt: Date }

export function authorizationDigest(header: string | undefined): string {
  const value = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '')?.[1]
  if (!value) throw new ApiError('UNAUTHENTICATED')
  return digest(value)
}

export async function authorizedPrincipal(db: Pool | PoolClient, hash: string, now: number): Promise<AuthorizedPrincipal> {
  const { rows: [principal] } = await db.query<AuthorizedPrincipal>(
    `SELECT s.role, s.tenant_id AS "tenantId", s.id, l.id AS "loginId", NULL::uuid AS "sessionId",
            LEAST(a.expires_at, l.expires_at) AS "bearerExpiresAt"
     FROM echosign.staff_access a
     JOIN echosign.staff_login l ON l.id = a.login_id
     JOIN echosign.staff s ON s.id = l.staff_id
     WHERE a.digest = $1 AND a.expires_at > $2 AND l.expires_at > $2 AND NOT l.revoked AND NOT s.disabled
     UNION ALL
     SELECT 'mobile', tenant_id, NULL, NULL, id, expires_at
     FROM echosign.counter_session
     WHERE mobile_digest = $1 AND expires_at > $2`,
    [hash, new Date(now)],
  )
  if (!principal) throw new ApiError('UNAUTHENTICATED')
  return principal
}

const credentials = (loginId: string, loginDeadline: Date, now: number) => ({
  loginId,
  accessToken: token(),
  refreshToken: token(),
  accessDeadline: new Date(Math.min(now + accessLifetime, loginDeadline.getTime())),
  loginDeadline,
})

type Credentials = ReturnType<typeof credentials>

async function issue(client: PoolClient, issued: Credentials, user: Staff) {
  await client.query(
    'INSERT INTO echosign.staff_access (digest, login_id, expires_at) VALUES ($1, $2, $3)',
    [digest(issued.accessToken), issued.loginId, issued.accessDeadline],
  )
  await client.query(
    'INSERT INTO echosign.staff_refresh (digest, login_id) VALUES ($1, $2)',
    [digest(issued.refreshToken), issued.loginId],
  )
  return { accessToken: issued.accessToken, expiresAt: issued.accessDeadline.toISOString(), user }
}

function readRefresh(cookie: string | undefined): string {
  const entries = (cookie ?? '').split(';').map(entry => entry.trim())
    .filter(entry => entry.startsWith(refreshCookie + '='))
  const value = entries[0]?.slice(refreshCookie.length + 1)
  if (entries.length !== 1 || !value || !tokenPattern.test(value)) {
    throw new ApiError('UNAUTHENTICATED')
  }
  return digest(value)
}

export class Auth {
  private readonly pool: Pool
  private readonly clock: Clock
  private readonly cookiePolicy: string

  constructor(pool: Pool, clock: Clock, crossSiteRefreshCookie = false) {
    this.pool = pool
    this.clock = clock
    this.cookiePolicy = crossSiteRefreshCookie ? 'SameSite=None; Partitioned' : 'SameSite=Strict'
  }

  private formatCookie(value: string, expires: Date) {
    return `${refreshCookie}=${value}; Path=/v1/auth; Secure; HttpOnly; ${this.cookiePolicy}; Expires=${expires.toUTCString()}`
  }

  clearCookie() {
    return this.formatCookie('', new Date(0))
  }

  async login(input: LoginBody) {
    const { rows: [account] } = await this.pool.query<Staff & { password_hash: string; disabled: boolean }>(
      'SELECT id, tenant_id AS "tenantId", role, password_hash, disabled FROM echosign.staff WHERE email = $1',
      [input.email],
    )
    const valid = await verifyPassword(input.password, account?.password_hash)
    if (!valid || !account || account.disabled) throw new ApiError('UNAUTHENTICATED')
    const now = this.clock()
    const issued = credentials(randomUUID(), new Date(now + loginLifetime), now)
    return transaction(this.pool, async client => {
      await client.query(
        'INSERT INTO echosign.staff_login (id, staff_id, expires_at) VALUES ($1, $2, $3)',
        [issued.loginId, account.id, issued.loginDeadline],
      )
      const { id, tenantId, role } = account
      const body = await issue(client, issued, { id, tenantId, role })
      return { body, cookie: this.formatCookie(issued.refreshToken, issued.loginDeadline) }
    })
  }

  async refresh(cookie: string | undefined) {
    const hash = readRefresh(cookie)
    const result = await transaction(this.pool, async client => {
      const { rows: [login] } = await client.query<StaffPrincipal & { expires_at: Date; revoked: boolean }>(
        `SELECT s.id, s.tenant_id AS "tenantId", s.role, l.id AS "loginId", l.expires_at, l.revoked
         FROM echosign.staff_login l JOIN echosign.staff s ON s.id = l.staff_id
         WHERE l.id = (SELECT login_id FROM echosign.staff_refresh WHERE digest = $1)
           AND NOT s.disabled
         FOR UPDATE OF l`,
        [hash],
      )
      const now = this.clock()
      if (!login || login.revoked || login.expires_at.getTime() <= now) return
      const consumed = await client.query(
        'UPDATE echosign.staff_refresh SET consumed = true WHERE digest = $1 AND NOT consumed',
        [hash],
      )
      if (!consumed.rowCount) {
        await client.query('UPDATE echosign.staff_login SET revoked = true WHERE id = $1', [login.loginId])
        return
      }
      const { id, tenantId, role } = login
      const issued = credentials(login.loginId, login.expires_at, now)
      const body = await issue(client, issued, { id, tenantId, role })
      return { body, cookie: this.formatCookie(issued.refreshToken, issued.loginDeadline) }
    })
    if (!result) throw new ApiError('UNAUTHENTICATED')
    return result
  }

  async authenticate(header: string | undefined): Promise<Principal> {
    return authorizedPrincipal(this.pool, authorizationDigest(header), this.clock())
  }

  async logout(principal: StaffPrincipal): Promise<void> {
    await this.pool.query('UPDATE echosign.staff_login SET revoked = true WHERE id = $1', [principal.loginId])
  }
}

export function requireStaff(principal: Principal): StaffPrincipal {
  if (principal.role === 'mobile') throw new ApiError('FORBIDDEN')
  return principal
}
