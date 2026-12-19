import type { Pool } from 'pg'
import { z } from 'zod'
import type { Principal } from './auth.ts'
import { parse, type Locale } from './contract.ts'
import { page, pageFields, readCursor } from './operations-pagination.ts'
import { accessibleSession } from './sessions.ts'

const query = z.strictObject({ limit: pageFields.limit, cursor: pageFields.cursor })
export const historyLifetime = 86_400_000

type Delivery = {
  source: 'typed' | 'stt' | 'quick_phrase' | 'sign'
  operatorLocale: Locale
  mobileLocale: Locale
  operatorText: string
  mobileText: string
}

type Message = {
  id: string
  source: Delivery['source']
  locale: Locale
  text: string
  sourceLocale: Locale | null
  sourceText: string | null
  createdAt: Date
}

export async function saveDelivery(pool: Pool, sessionId: string, delivery: Delivery, now: number) {
  await pool.query(
    `INSERT INTO echosign.session_message
       (session_id, id, source, operator_locale, mobile_locale, operator_text, mobile_text, created_at)
     SELECT id, gen_random_uuid(), $2, $3, $4, $5, $6, $7 FROM echosign.counter_session
     WHERE id = $1 AND operator_history AND mobile_history AND closed_at IS NULL AND expires_at > $7`,
    [sessionId, delivery.source, delivery.operatorLocale, delivery.mobileLocale,
      delivery.operatorText, delivery.mobileText, new Date(now)],
  )
}

export type RecordDelivery = (sessionId: string, delivery: Delivery) => Promise<void>

export async function listMessages(
  pool: Pool, key: Buffer, principal: Principal, sessionId: string, params: unknown, now: number,
) {
  const session = await accessibleSession(pool, principal, sessionId, false)
  const { limit = 25, cursor } = parse(query, params)
  const scope = JSON.stringify(['messages', sessionId, principal.role])
  const [, after] = readCursor(key, scope, cursor)
  if (!session.operator_history || !session.mobile_history) return { items: [], nextCursor: null }
  const { rows } = await pool.query<Message>(
    `SELECT id, source, created_at AS "createdAt",
            CASE WHEN $3 THEN mobile_locale ELSE operator_locale END AS locale,
            CASE WHEN $3 THEN mobile_text ELSE operator_text END AS text,
            CASE WHEN source <> 'sign' THEN operator_locale END AS "sourceLocale",
            CASE WHEN source <> 'sign' THEN operator_text END AS "sourceText"
       FROM echosign.session_message
      WHERE session_id = $1 AND created_at > $2
        AND ($4::uuid IS NULL OR ordinal > (
          SELECT ordinal FROM echosign.session_message WHERE session_id = $1 AND id = $4
        ))
      ORDER BY ordinal LIMIT $5`,
    [sessionId, new Date(now - historyLifetime), principal.role === 'mobile', after, limit + 1],
  )
  return page(key, scope, rows, limit)
}
