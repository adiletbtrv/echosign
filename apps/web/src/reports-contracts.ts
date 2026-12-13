import { z } from "zod";
import { localeSchema, sectorSchema } from "./contracts";

const time = z.iso.datetime({ offset: true });
const count = z.int().nonnegative();
const counts = {
  sessionsCreated: count, sessionsJoined: count, inferenceWindows: count, uncertainWindows: count,
};

export const overview = z.strictObject({
  ...counts, from: time, to: time, p95InferenceMs: count.nullable(),
  bySector: z.array(z.strictObject({ sector: sectorSchema, ...counts })).min(1).max(3),
});

const entry = { id: z.uuid(), sector: sectorSchema, version: z.int().positive(), createdAt: time };
export const signal = z.strictObject({
  ...entry, locale: localeSchema, reason: z.enum(["low_confidence", "out_of_scope"]),
  confidence: z.number().min(0).max(1), modelVersion: z.string().max(64),
  status: z.enum(["open", "resolved"]),
  resolution: z.enum(["capture_example", "out_of_scope", "duplicate_signal"]).nullable(),
});
export const contribution = z.strictObject({
  ...entry, phraseId: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/), expiresAt: time,
  status: z.enum(["pending", "approved", "rejected"]),
  reviewReason: z.enum(["valid_sample", "wrong_gesture", "low_quality", "duplicate_sample"]).nullable(),
});
const nextCursor = z.string().min(1).nullable();
export const signals = z.strictObject({ items: z.array(signal), nextCursor });
export const contributions = z.strictObject({ items: z.array(contribution), nextCursor });
export const deck = z.strictObject({
  version: z.int().positive(), locale: localeSchema,
  cards: z.array(z.strictObject({
    id: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/), sector: sectorSchema, text: z.string().min(1).max(1000),
  })),
});
const coordinate = z.number().min(-2).max(2);
const hand = z.array(z.tuple([coordinate, coordinate, coordinate])).length(21).nullable();
export const sample = z.strictObject({
  consentVersion: z.literal("1"), captureFormat: z.literal("mediapipe_hands_v1"),
  frames: z.array(z.strictObject({ left: hand, right: hand })).min(15).max(150)
    .refine((frames) => frames.some((frame) => frame.left || frame.right)),
});

export type Item = z.infer<typeof signal> | z.infer<typeof contribution>;
export type Page = { items: Item[]; nextCursor: string | null };
