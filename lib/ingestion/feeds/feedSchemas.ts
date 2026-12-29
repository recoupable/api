import { z } from "zod";
import { INGESTION_MAX_ARTIFACT_BYTES, INGESTION_MAX_COLUMNS, INGESTION_MAX_ROWS } from "../const";
import { ingestionContractSchema } from "../ingestionContractSchema";
import { ingestionColumnNameSchema } from "../ingestionFieldSchema";

export const limits = {
  pages: 64,
  page_bytes: 256 * 1024,
  page_rows: INGESTION_MAX_ROWS,
  columns: INGESTION_MAX_COLUMNS,
  artifact_bytes: INGESTION_MAX_ARTIFACT_BYTES,
  rows: 65536,
  versions_per_period: 32,
  backfill_periods: 7,
  coverage_periods: 31,
} as const;

export const feedId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const date = z.iso.date();
const index = z
  .int()
  .min(0)
  .max(limits.pages - 1);
const feed = z.strictObject({ feed_id: feedId });
export const rangeSchema = feed.extend({ from: date, through: date });
export const coverageSchema = z.union([rangeSchema, feed]);
export const versionSchema = feed.extend({ period: date, revision: z.int().positive() });
export const pageSchema = versionSchema.extend({
  page: index,
  stage: z.enum(["bronze", "silver", "gold"]),
});

export const registrationSchema = feed.extend({
  source_id: token,
  delivery: z.literal("event"),
  format: z.literal("jsonl"),
  starts_on: date,
  cadence: z.enum(["daily", "weekly"]),
  due_hour_utc: z.int().min(0).max(23),
  missing_after_hours: z.int().min(1).max(168),
  lookback_periods: z.int().min(1).max(limits.coverage_periods),
  contract: ingestionContractSchema.refine(
    c =>
      !c.aggregate &&
      !c.workbook &&
      !c.sheet &&
      !c.text_table &&
      !c.records_path.length &&
      c.header_row === 1 &&
      c.delimiter === ",",
    "Feed pages require a flat JSONL detail contract",
  ),
});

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

const issue = z.strictObject({
  code: z.string().regex(/^[A-Z_]{1,64}$/),
  page: index.optional(),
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

export type Registration = z.infer<typeof registrationSchema>;
export type FeedEvent = z.infer<typeof eventSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export type FeedIssue = z.infer<typeof issue>;
export type FeedResult = z.infer<typeof resultSchema>;
export type Checkpoint = z.infer<typeof checkpointSchema>;
