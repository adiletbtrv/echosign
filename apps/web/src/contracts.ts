import { z } from "zod";

export const localeSchema = z.enum(["ru", "ky"]);
export const sectorSchema = z.enum(["public_service", "healthcare", "banking"]);
const dateTime = z.iso.datetime({ offset: true });
const token = z.string().min(32).max(4096);

export const staffAccessSchema = z.strictObject({
  accessToken: token,
  expiresAt: dateTime,
  user: z.strictObject({
    id: z.uuid(),
    tenantId: z.uuid(),
    role: z.enum(["operator", "reviewer"]),
  }),
});

export const sessionSchema = z.strictObject({
  id: z.uuid(),
  sector: sectorSchema,
  status: z.enum(["waiting", "active", "closed", "expired"]),
  operatorLocale: localeSchema,
  mobileLocale: localeSchema.nullable(),
  historyEnabled: z.boolean(),
  createdAt: dateTime,
  expiresAt: dateTime,
  endedAt: dateTime.nullable(),
});

export const sessionQrSchema = z.strictObject({
  session: sessionSchema,
  qr: z.strictObject({
    payload: z.strictObject({
      v: z.literal(1),
      joinCode: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    }),
    expiresAt: dateTime,
  }),
});

export const streamTicketSchema = z.strictObject({
  ticket: token,
  expiresAt: dateTime,
});

const errorCodeSchema = z.enum([
  "INVALID_REQUEST", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "CONFLICT",
  "SESSION_ENDED", "QR_UNAVAILABLE", "PAYLOAD_TOO_LARGE", "UNSUPPORTED_MEDIA_TYPE",
  "RATE_LIMITED", "SERVICE_UNAVAILABLE", "INTERNAL_ERROR",
]);

export const errorEnvelopeSchema = z.strictObject({
  error: z.strictObject({
    code: errorCodeSchema,
    message: z.string().max(300),
    requestId: z.uuid(),
    fields: z.array(z.strictObject({
      path: z.string(),
      code: z.enum(["missing", "type", "format", "range", "value", "unknown"]),
    })).max(20).optional(),
  }),
});

export type Locale = z.infer<typeof localeSchema>;
export type Sector = z.infer<typeof sectorSchema>;
export type StaffAccess = z.infer<typeof staffAccessSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type SessionQr = z.infer<typeof sessionQrSchema>;
export type StreamTicket = z.infer<typeof streamTicketSchema>;
export type ErrorCode = z.infer<typeof errorCodeSchema>;
