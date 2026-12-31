import { z } from "zod";
import { ingestionColumnNameSchema } from "../ingestionFieldSchema";
import { digest, pageSchema } from "./feedSchemas";

const issue = z.strictObject({
  code: z.string().regex(/^[A-Z_]{1,64}$/),
  page: pageSchema.shape.page.optional(),
  row: z.int().positive().optional(),
  field: ingestionColumnNameSchema.optional(),
});
export const checkpointSchema = z.strictObject({
  source_sha256: digest,
  rows: z.int().nonnegative(),
  silver_sha256: digest,
  gold_sha256: digest.nullable(),
  issue: issue.nullable(),
});
export const retrySchema = z.strictObject({
  code: z.enum(["PAGE_UNAVAILABLE", "PAGE_MISMATCH"]),
  observed_at: z.iso.datetime(),
  actual_bytes: z.int().nonnegative().nullable(),
  actual_sha256: digest.nullable(),
});
export const resultSchema = z.strictObject({
  receipt_sha256: digest,
  actual_sha256: digest.nullable(),
  rows: z.int().nonnegative(),
  issue: issue.nullable(),
  controls: z
    .array(
      z.strictObject({
        field: ingestionColumnNameSchema,
        expected: z.string(),
        actual: z.string(),
        passed: z.boolean(),
      }),
    )
    .max(100),
});

export type FeedIssue = z.infer<typeof issue>;
export type FeedResult = z.infer<typeof resultSchema>;
export type Checkpoint = z.infer<typeof checkpointSchema>;
