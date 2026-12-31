import { z } from "zod";
import { digest, limits, token, versionSchema } from "./feedSchemas";

const occurrence = versionSchema.extend({ source_id: token, source_version: token });
export const eventSchema = z.discriminatedUnion("kind", [
  occurrence.extend({
    kind: z.literal("data"),
    source_sha256: digest,
    expected_rows: z.int().min(1).max(limits.rows),
    pages: z
      .array(
        z.strictObject({
          bytes: z.int().min(1).max(limits.page_bytes),
          sha256: digest,
        }),
      )
      .min(1)
      .max(limits.pages),
  }),
  occurrence.extend({ kind: z.literal("no_activity"), confirmation: token }),
]);

export const receiptSchema = z.strictObject({
  event: eventSchema,
  registration_sha256: digest,
  observed_at: z.iso.datetime(),
  via: z.enum(["event", "backfill"]),
});

export type FeedEvent = z.infer<typeof eventSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
