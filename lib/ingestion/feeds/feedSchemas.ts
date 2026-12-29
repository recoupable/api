import { z } from "zod";
import { INGESTION_MAX_ARTIFACT_BYTES, INGESTION_MAX_COLUMNS, INGESTION_MAX_ROWS } from "../const";
import { ingestionContractSchema } from "../ingestionContractSchema";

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
export const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
export const digest = z.string().regex(/^[a-f0-9]{64}$/);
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

export type Registration = z.infer<typeof registrationSchema>;
