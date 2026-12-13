import { z } from 'zod'

export const locale = z.enum(['ru', 'ky'])
export const sector = z.enum(['public_service', 'healthcare', 'banking'])

export const uuid = z.guid().transform(value => value.toLowerCase())
export const emptyBody = z.undefined()
export const loginBody = z.strictObject({
  email: z.email().max(254).transform(value => value.toLowerCase()),
  password: z.string().min(1).refine(value => Array.from(value).length <= 128),
})
export const createBody = z.strictObject({
  sector,
  operatorLocale: locale,
  historyRequested: z.boolean().default(false),
})
export const joinBody = z.strictObject({
  joinCode: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  locale,
  historyConsent: z.boolean().default(false),
})

export type Locale = z.infer<typeof locale>
export type Sector = z.infer<typeof sector>
export type LoginBody = z.infer<typeof loginBody>
export type CreateBody = z.infer<typeof createBody>
export type JoinBody = z.infer<typeof joinBody>
export type Clock = () => number

const errors = {
  INVALID_REQUEST: [400, 'Invalid request.'],
  UNAUTHENTICATED: [401, 'Authentication required.'],
  FORBIDDEN: [403, 'Access denied.'],
  NOT_FOUND: [404, 'Resource not found.'],
  CONFLICT: [409, 'Request conflicts with the current state.'],
  SESSION_ENDED: [409, 'The session has ended.'],
  QR_UNAVAILABLE: [410, 'The QR code is unavailable.'],
  PAYLOAD_TOO_LARGE: [413, 'Request body is too large.'],
  UNSUPPORTED_MEDIA_TYPE: [415, 'Unsupported request content type.'],
  RATE_LIMITED: [429, 'Too many requests.'],
  SERVICE_UNAVAILABLE: [503, 'Service unavailable.'],
  INTERNAL_ERROR: [500, 'Internal server error.'],
} as const

export class ApiError extends Error {
  readonly status: number
  readonly code: keyof typeof errors

  constructor(code: keyof typeof errors) {
    const [status, message] = errors[code]
    super(message)
    this.status = status
    this.code = code
  }
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new ApiError('INVALID_REQUEST')
  return result.data
}
