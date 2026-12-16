import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { ApiError, parse, sector, uuid } from './contract.ts'

export const pageFields = {
  sector: sector.optional(),
  limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.int().min(1).max(100)).optional(),
  cursor: z.string().max(512).optional(),
}

const position = z.tuple([z.iso.datetime(), uuid])
type Row = { id: string; createdAt: Date }

function signature(key: Buffer, scope: string, payload: string) {
  return createHmac('sha256', key).update(JSON.stringify([scope, payload])).digest()
}

export function readCursor(key: Buffer, scope: string, cursor: string | undefined) {
  if (cursor === undefined) return [null, null]
  const parts = /^([\w-]+)\.([\w-]{43})$/.exec(cursor)
  if (!parts) throw new ApiError('INVALID_REQUEST')
  const [, payload, encoded] = parts
  if (!payload || !encoded) throw new ApiError('INVALID_REQUEST')
  const tag = Buffer.from(encoded, 'base64url')
  if (!timingSafeEqual(signature(key, scope, payload), tag)) throw new ApiError('INVALID_REQUEST')
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(payload, 'base64url').toString())
  } catch {
    throw new ApiError('INVALID_REQUEST')
  }
  return parse(position, value)
}

export function page<T extends Row>(key: Buffer, scope: string, rows: T[], limit: number) {
  const items = rows.slice(0, limit)
  const last = items.at(-1)
  if (!last || rows.length <= limit) return { items, nextCursor: null }
  const position = Buffer.from(JSON.stringify([last.createdAt, last.id])).toString('base64url')
  return { items, nextCursor: position + '.' + signature(key, scope, position).toString('base64url') }
}
