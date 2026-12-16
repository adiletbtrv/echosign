import { z } from 'zod'
import type { Locale, Sector } from './contract.ts'
import type { LandmarkWindow } from './stream-messages.ts'

const label = z.string().min(1).max(64)
const confidence = z.number().min(0).max(1)
const reason = z.enum(['low_confidence', 'out_of_scope'])
const text = z.string().min(1).max(1_000)
const result = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('translated'), text, translations: z.strictObject({ ru: text, ky: text }),
    glosses: z.array(label).max(16), confidence, reason: z.null(), modelVersion: label,
  }),
  z.strictObject({
    status: z.literal('uncertain'), text: z.null(), translations: z.null(),
    glosses: z.tuple([]), confidence, reason, modelVersion: label,
  }),
  z.strictObject({
    status: z.literal('no_hands'), text: z.null(), translations: z.null(),
    glosses: z.tuple([]), confidence: z.null(), reason: z.null(), modelVersion: z.null(),
  }),
])

export type InferenceResult = z.infer<typeof result>
export type Inference = (input: {
  sector: Sector; locale: Locale; frames: LandmarkWindow['frames']
}, signal: AbortSignal) => Promise<InferenceResult>

export function inferenceHeaders(url: string, key?: string): Record<string, string> {
  if (!key) return {}
  const target = new URL(url)
  if (target.protocol !== 'https:' || target.username || target.password) {
    throw new Error('Set an HTTPS inference endpoint without embedded credentials.')
  }
  return { Authorization: 'Bearer ' + key }
}

export function createInference(url: string, key?: string): Inference {
  const headers = inferenceHeaders(url, key)
  return async (input, signal) => {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', headers: { ...headers, 'Content-Type': 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]), body: JSON.stringify(input),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Inference unavailable')
    }
    return result.parse(await response.json())
  }
}
