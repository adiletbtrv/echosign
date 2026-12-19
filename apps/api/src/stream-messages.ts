import { createHash } from 'node:crypto'
import { z } from 'zod'
import { locale, uuid } from './contract.ts'

const coordinate = z.number().min(-2).max(2)
  .refine(value => value === Math.round(value * 10_000) / 10_000)
const landmark = z.tuple([coordinate, coordinate, coordinate])
const hand = z.array(landmark).length(21).nullable()
export const landmarkFrame = z.strictObject({ left: hand, right: hand })
const landmarkWindow = z.strictObject({
  seq: z.int().min(0).max(2_147_483_647),
  captureStartMs: z.int().min(0),
  durationMs: z.literal(500),
  captureFormat: z.literal('mediapipe_hands_v1'),
  frames: z.array(landmarkFrame).length(15),
})

const messageFields = { messageId: uuid, locale }
const messageText = z.string().min(1).refine(value =>
  value === value.trim() && Array.from(value).length <= 1_000 && !/[\uD800-\uDFFF]/u.test(value),
)
const operatorMessage = z.discriminatedUnion('source', [
  z.strictObject({
    ...messageFields,
    source: z.literal('stt'),
    phase: z.enum(['interim', 'final']),
    text: messageText,
    phraseId: z.null(),
  }),
  z.strictObject({
    ...messageFields,
    source: z.literal('typed'),
    phase: z.literal('final'),
    text: messageText,
    phraseId: z.null(),
  }),
  z.strictObject({
    ...messageFields,
    source: z.literal('quick_phrase'),
    phase: z.literal('final'),
    text: z.null(),
    phraseId: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/),
  }),
])

const envelope = { v: z.literal(1), id: uuid, sessionId: uuid }
const clientStreamMessage = z.discriminatedUnion('type', [
  z.strictObject({
    ...envelope,
    type: z.literal('session.resume'),
    payload: z.strictObject({ afterEventId: uuid.nullable() }),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal('session.locale.update'),
    payload: z.strictObject({ locale }),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal('landmarks.window'),
    payload: landmarkWindow,
  }),
  z.strictObject({
    ...envelope,
    type: z.literal('operator.message'),
    payload: operatorMessage,
  }),
  z.strictObject({
    ...envelope,
    type: z.literal('event.ack'),
    payload: z.strictObject({ eventId: uuid, status: z.enum(['accepted', 'duplicate']) }),
  }),
])

export type LandmarkWindow = z.infer<typeof landmarkWindow>
export type OperatorMessage = z.infer<typeof operatorMessage>
export type ClientStreamMessage = z.infer<typeof clientStreamMessage>

function hasRepeatedFields(json: string): boolean {
  // JSON.parse has already checked syntax. Only a property name can precede a colon.
  const fields: Set<string>[] = []
  for (const [token, string, colon] of json.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}]/gs)) {
    if (token === '{') fields.push(new Set())
    else if (token === '}') fields.pop()
    else if (string !== undefined && colon !== undefined) {
      const name: string = JSON.parse(string)
      const current = fields.at(-1)
      if (current?.has(name)) return true
      current?.add(name)
    }
  }
  return false
}

export function parseStreamMessage(text: string): ClientStreamMessage | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (hasRepeatedFields(text)) return undefined
  const result = clientStreamMessage.safeParse(value)
  return result.success ? result.data : undefined
}

export function streamMessageDigest(event: ClientStreamMessage): string {
  // Strict Zod objects rebuild fields in schema order, independent of JSON key order.
  return createHash('sha256').update(JSON.stringify([event.type, event.payload])).digest('hex')
}
