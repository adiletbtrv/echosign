import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import { authorizationDigest, authorizedPrincipal, type Principal } from './auth.ts'
import { ApiError, type Clock, type Sector, parse, sector } from './contract.ts'
import { digest, token } from './credentials.ts'
import { transaction } from './database.ts'
import { idempotent } from './idempotency.ts'
import { page, pageFields, readCursor } from './operations-pagination.ts'
import { findPhraseCard } from './phrase-cards.ts'
import { landmarkFrame } from './stream-messages.ts'

export const contributionMaxBytes = 512 * 1024
const contributionLifetimeMs = 90 * 86_400_000
const reasons = z.enum(['valid_sample', 'wrong_gesture', 'low_quality', 'duplicate_sample'])
const statuses = z.enum(['pending', 'approved', 'rejected'])
const sample = z.strictObject({
  consentVersion: z.literal('1'),
  captureFormat: z.literal('mediapipe_hands_v1'),
  frames: z.array(landmarkFrame).min(15).max(150)
    .refine(frames => frames.some(frame => frame.left !== null || frame.right !== null)),
})
const createBody = z.strictObject({
  sector, phraseId: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/), consentAccepted: z.literal(true), sample,
})
const reviewBody = z.strictObject({
  version: z.int().min(1), decision: z.enum(['approved', 'rejected']), reason: reasons,
}).refine(({ decision, reason }) => (decision === 'approved') === (reason === 'valid_sample'))
const listQuery = z.strictObject({ ...pageFields, status: statuses.optional() })

const fields = 'id, sector, phrase_id AS "phraseId", ' +
  'CASE WHEN review_reason IS NULL THEN \'pending\' WHEN review_reason = \'valid_sample\' THEN \'approved\' ELSE \'rejected\' END AS status, ' +
  'version, review_reason AS "reviewReason", created_at AS "createdAt", expires_at AS "expiresAt"'
type Contribution = {
  id: string; sector: Sector; phraseId: string; status: z.infer<typeof statuses>; version: number
  reviewReason: z.infer<typeof reasons> | null; createdAt: Date; expiresAt: Date
}

function owner(principal: Principal): ['staff' | 'mobile', string] {
  return principal.role === 'mobile' ? ['mobile', principal.sessionId] : ['staff', principal.id]
}

export class Contributions {
  private readonly pool: Pool
  private readonly key: Buffer
  private readonly clock: Clock

  constructor(pool: Pool, key: Buffer, clock: Clock) {
    this.pool = pool
    this.key = key
    this.clock = clock
  }

  async create(principal: Principal, requestKey: string, value: unknown) {
    const input = parse(createBody, value)
    if (!findPhraseCard(input.phraseId, input.sector)) throw new ApiError('INVALID_REQUEST')
    const [kind, ownerId] = owner(principal)
    const scope = JSON.stringify(['contribution', principal.tenantId, kind, ownerId, requestKey])
    return transaction(this.pool, client =>
      idempotent(client, this.key, scope, digest(JSON.stringify(input)), this.clock, async () => {
        const now = this.clock()
        const withdrawalToken = token()
        const { rows: [contribution] } = await client.query<Contribution>(
          `INSERT INTO echosign.contribution
           (id, tenant_id, owner_kind, owner_id, sector, phrase_id, withdrawal_digest, sample, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${fields}`,
          [randomUUID(), principal.tenantId, kind, ownerId, input.sector, input.phraseId, digest(withdrawalToken),
            JSON.stringify(input.sample), new Date(now), new Date(now + contributionLifetimeMs)],
        )
        if (!contribution) throw new ApiError('INTERNAL_ERROR')
        return { contribution, withdrawalToken }
      }),
    )
  }

  async list(principal: Principal, value: unknown) {
    const { sector, status, cursor, limit = 25 } = parse(listQuery, value)
    const [kind, ownerId] = owner(principal)
    const scope = JSON.stringify(['contributions', principal.tenantId, principal.role, ownerId, sector, status])
    const [created, id] = readCursor(this.key, scope, cursor)
    const { rows } = await this.pool.query<Contribution>(
      `SELECT ${fields} FROM echosign.contribution
       WHERE tenant_id = $1 AND expires_at > $2 AND removed_at IS NULL
         AND ($3::boolean OR (owner_kind = $4 AND owner_id = $5))
         AND ($6::text IS NULL OR sector = $6)
         AND ($7::text IS NULL OR CASE WHEN review_reason IS NULL THEN 'pending'
           WHEN review_reason = 'valid_sample' THEN 'approved' ELSE 'rejected' END = $7)
         AND ($8::timestamptz IS NULL OR (created_at, id) < ($8, $9::uuid))
       ORDER BY created_at DESC, id DESC LIMIT $10`,
      [principal.tenantId, new Date(this.clock()), principal.role === 'reviewer', kind, ownerId,
        sector, status, created, id, limit + 1],
    )
    return page(this.key, scope, rows, limit)
  }

  async get(principal: Principal, id: string) {
    const [kind, ownerId] = owner(principal)
    const { rows: [entry] } = await this.pool.query<Contribution>(
      `SELECT ${fields} FROM echosign.contribution
       WHERE tenant_id = $1 AND id = $2 AND expires_at > $3 AND removed_at IS NULL
         AND ($4::boolean OR (owner_kind = $5 AND owner_id = $6))`,
      [principal.tenantId, id, new Date(this.clock()), principal.role === 'reviewer', kind, ownerId],
    )
    if (!entry) throw new ApiError('NOT_FOUND')
    return entry
  }

  async sample(principal: Principal, id: string) {
    if (principal.role !== 'reviewer') throw new ApiError('FORBIDDEN')
    return transaction(this.pool, async client => {
      const now = new Date(this.clock())
      const { rows: [entry] } = await client.query<{ sample: z.infer<typeof sample> }>(
        `SELECT sample FROM echosign.contribution
         WHERE tenant_id = $1 AND id = $2 AND expires_at > $3 AND removed_at IS NULL FOR UPDATE`,
        [principal.tenantId, id, now],
      )
      if (!entry) throw new ApiError('NOT_FOUND')
      await client.query(
        'INSERT INTO echosign.contribution_sample_audit (contribution_id, reviewer_id, accessed_at) VALUES ($1, $2, $3)',
        [id, principal.id, now],
      )
      return entry.sample
    })
  }

  async review(principal: Principal, id: string, value: unknown) {
    if (principal.role !== 'reviewer') throw new ApiError('FORBIDDEN')
    const { version, reason } = parse(reviewBody, value)
    return transaction(this.pool, async client => {
      const { rows: [entry] } = await client.query<{ version: number; owner_kind: string; owner_id: string }>(
        `SELECT version, owner_kind, owner_id FROM echosign.contribution
         WHERE tenant_id = $1 AND id = $2 AND expires_at > $3 AND removed_at IS NULL FOR UPDATE`,
        [principal.tenantId, id, new Date(this.clock())],
      )
      if (!entry) throw new ApiError('NOT_FOUND')
      if (entry.owner_kind === 'staff' && entry.owner_id === principal.id) throw new ApiError('FORBIDDEN')
      if (entry.version !== 1 || version !== entry.version) throw new ApiError('CONFLICT')
      const { rows: [updated] } = await client.query<Contribution>(
        `UPDATE echosign.contribution SET review_reason = $3, version = version + 1
         WHERE tenant_id = $1 AND id = $2 RETURNING ${fields}`, [principal.tenantId, id, reason],
      )
      return updated
    })
  }

  async withdraw(id: string, authorization: string | undefined) {
    const hash = authorizationDigest(authorization)
    const now = new Date(this.clock())
    const byToken = await this.pool.query(
      `UPDATE echosign.contribution SET removed_at = COALESCE(removed_at, $3), sample = NULL
       WHERE id = $1 AND withdrawal_digest = $2 AND expires_at > $3`, [id, hash, now],
    )
    if (byToken.rowCount) return
    const principal = await authorizedPrincipal(this.pool, hash, now.getTime())
    const [kind, ownerId] = owner(principal)
    const result = await this.pool.query(
      `UPDATE echosign.contribution SET removed_at = COALESCE(removed_at, $5), sample = NULL
       WHERE id = $1 AND tenant_id = $2 AND owner_kind = $3 AND owner_id = $4 AND expires_at > $5`,
      [id, principal.tenantId, kind, ownerId, now],
    )
    if (!result.rowCount) throw new ApiError('NOT_FOUND')
  }
}
