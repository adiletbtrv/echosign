import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import { ApiError, type Clock, type Locale, type Sector, parse, sector } from './contract.ts'
import type { InferenceResult } from './inference.ts'
import { transaction } from './database.ts'
import { page, pageFields, readCursor } from './operations-pagination.ts'

export const overviewQuery = z.strictObject({ from: z.iso.datetime(), to: z.iso.datetime(), sector: sector.optional() })
const queueStatus = z.enum(['open', 'resolved'])
const resolution = z.enum(['capture_example', 'out_of_scope', 'duplicate_signal'])
export const queueQuery = z.strictObject({ ...pageFields, status: queueStatus.optional() })
export const resolveBody = z.strictObject({ version: z.int().min(1), resolution })

const day = 86_400_000
const queueFields = 'id, sector, locale, reason, confidence, model_version AS "modelVersion", ' +
  'CASE WHEN resolution IS NULL THEN \'open\' ELSE \'resolved\' END AS status, version, created_at AS "createdAt", resolution'

type Counts = {
  sector: Sector; sessionsCreated: number; sessionsJoined: number; inferenceWindows: number; uncertainWindows: number
}
type QueueItem = {
  id: string; sector: Sector; locale: Locale; reason: 'low_confidence' | 'out_of_scope'; confidence: number
  modelVersion: string; status: z.infer<typeof queueStatus>; version: number; createdAt: Date
  resolution: z.infer<typeof resolution> | null
}

export class Analytics {
  private readonly pool: Pool
  private readonly clock: Clock
  private readonly key: Buffer

  constructor(pool: Pool, clock: Clock, key: Buffer) {
    this.pool = pool
    this.clock = clock
    this.key = key
  }

  async overview(tenantId: string, value: unknown) {
    const { from, to, sector: selected } = parse(overviewQuery, value)
    const start = new Date(from)
    const end = new Date(to)
    if (end <= start || end.getTime() - start.getTime() > 31 * day) throw new ApiError('INVALID_REQUEST')
    const { rows } = await this.pool.query<Counts & { p95InferenceMs: number | null }>(
      `WITH sectors AS (
         SELECT unnest($4::text[]) AS sector
       ), sessions AS (
         SELECT sector, count(*)::int AS created, count(mobile_locale)::int AS joined
         FROM echosign.counter_session
         WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3 AND sector = ANY($4::text[])
         GROUP BY sector
       ), source AS (
         SELECT sector, latency_ms, windows, uncertain_windows FROM echosign.inference_measurement
         WHERE tenant_id = $1 AND completed_at >= $2 AND completed_at < $3 AND sector = ANY($4::text[])
       ), inference AS (
         SELECT sector, sum(windows)::int AS windows, sum(uncertain_windows)::int AS uncertain
         FROM source GROUP BY sector
       ), histogram AS (
         SELECT latency_ms, sum(windows)::bigint AS bucket FROM source GROUP BY latency_ms
       ), cumulative AS (
         SELECT latency_ms, sum(bucket) OVER (ORDER BY latency_ms) AS cumulative,
                sum(bucket) OVER () AS total FROM histogram
       ), latency AS (
         SELECT min(latency_ms) FILTER (WHERE cumulative >= total * 0.95) AS p95 FROM cumulative
       )
       SELECT sectors.sector, COALESCE(created, 0) AS "sessionsCreated", COALESCE(joined, 0) AS "sessionsJoined",
              COALESCE(windows, 0) AS "inferenceWindows", COALESCE(uncertain, 0) AS "uncertainWindows",
              p95 AS "p95InferenceMs"
       FROM sectors LEFT JOIN sessions USING (sector) LEFT JOIN inference USING (sector) CROSS JOIN latency
       ORDER BY array_position($4::text[], sectors.sector)`,
      [tenantId, start, end, selected ? [selected] : sector.options],
    )
    const bySector = rows.map(({ sector, sessionsCreated, sessionsJoined, inferenceWindows, uncertainWindows }) => ({
      sector, sessionsCreated, sessionsJoined, inferenceWindows, uncertainWindows,
    }))
    return {
      from: start.toISOString(), to: end.toISOString(), bySector, p95InferenceMs: rows[0]?.p95InferenceMs ?? null,
      sessionsCreated: bySector.reduce((sum, row) => sum + row.sessionsCreated, 0),
      sessionsJoined: bySector.reduce((sum, row) => sum + row.sessionsJoined, 0),
      inferenceWindows: bySector.reduce((sum, row) => sum + row.inferenceWindows, 0),
      uncertainWindows: bySector.reduce((sum, row) => sum + row.uncertainWindows, 0),
    }
  }

  async list(tenantId: string, callerId: string, value: unknown) {
    const { sector, status, cursor, limit = 25 } = parse(queueQuery, value)
    const scope = JSON.stringify(['uncertain', tenantId, callerId, sector, status])
    const [created, id] = readCursor(this.key, scope, cursor)
    const { rows } = await this.pool.query<QueueItem>(
      `SELECT ${queueFields} FROM echosign.uncertain_gesture
       WHERE tenant_id = $1 AND created_at > $2
         AND ($3::text IS NULL OR sector = $3)
         AND ($4::text IS NULL OR (resolution IS NULL) = ($4 = 'open'))
         AND ($5::timestamptz IS NULL OR (created_at, id) < ($5, $6::uuid))
       ORDER BY created_at DESC, id DESC LIMIT $7`,
      [tenantId, new Date(this.clock() - 30 * day), sector, status, created, id, limit + 1],
    )
    return page(this.key, scope, rows, limit)
  }

  async resolve(tenantId: string, id: string, value: unknown) {
    const { version, resolution } = parse(resolveBody, value)
    return transaction(this.pool, async client => {
      const args = [tenantId, id, new Date(this.clock() - 30 * day)]
      const { rows: [item] } = await client.query<QueueItem>(
        `SELECT ${queueFields} FROM echosign.uncertain_gesture
         WHERE tenant_id = $1 AND id = $2 AND created_at > $3 FOR UPDATE`, args,
      )
      if (!item) throw new ApiError('NOT_FOUND')
      if (item.version !== version || item.status !== 'open') throw new ApiError('CONFLICT')
      const { rows: [updated] } = await client.query<QueueItem>(
        `UPDATE echosign.uncertain_gesture SET resolution = $3, version = version + 1
         WHERE tenant_id = $1 AND id = $2 RETURNING ${queueFields}`, [tenantId, id, resolution],
      )
      return updated
    })
  }

  async record(tenantId: string, sector: Sector, locale: Locale, result: InferenceResult, latencyMs: number) {
    if (result.status === 'no_hands') return
    const completed = new Date(this.clock())
    await transaction(this.pool, async client => {
      await client.query(
        `INSERT INTO echosign.inference_measurement (tenant_id, sector, completed_at, latency_ms, windows, uncertain_windows)
         VALUES ($1, $2, $3, $4, 1, $5)
         ON CONFLICT (tenant_id, completed_at, sector, latency_ms) DO UPDATE SET
           windows = inference_measurement.windows + 1,
           uncertain_windows = inference_measurement.uncertain_windows + excluded.uncertain_windows`,
        [tenantId, sector, completed, latencyMs, result.status === 'uncertain' ? 1 : 0],
      )
      if (result.status === 'uncertain') await client.query(
        `INSERT INTO echosign.uncertain_gesture (id, tenant_id, sector, locale, reason, confidence, model_version, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [randomUUID(), tenantId, sector, locale, result.reason, result.confidence, result.modelVersion, completed],
      )
    })
  }
}
