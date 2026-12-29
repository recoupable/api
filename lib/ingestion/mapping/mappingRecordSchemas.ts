import { z } from "zod";
import { ingestionContractSchema } from "../ingestionContractSchema";
import { ingestionCompletionSchema } from "../ingestionCompletionSchema";
import { ingestionFormatSchema as format } from "../ingestionFormatSchema";
import {
  ingestionDigestSchema as digest,
  ingestionKeySchema,
  ingestionSourceSchema,
} from "../ingestionSourceSchema";
import { mappingTargetSchema as target } from "./mappingRequestSchema";

const actor = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const engine = z.enum(["1", "2"]);
const column = z.object({
  source: z.string(),
  source_sheet: z.string().optional(),
  header_row: z.number().int().positive().optional(),
});
const question = z.object({
  code: z.string(),
  field: z.string().optional(),
  detail: z.string().optional(),
  source: z.string().optional(),
  source_sheet: z.string().optional(),
  candidates: z.array(z.string()).optional(),
});
const summary = ingestionCompletionSchema.options[0].shape;

// Read only the evidence needed by the next operation. A digest protects the bytes,
// while the schema checks their meaning before using any stored decision.
export const mappingRecordSchemas = {
  source: z.object({
    filename: ingestionSourceSchema.options[0].shape.filename,
    format,
    source_sha256: digest,
    job_id: digest.optional(),
    connector_id: ingestionKeySchema.optional(),
  }),
  proposal: z.object({
    actor,
    decision: z.enum(["propose", "revise"]),
    source_id: digest,
    target,
    parent_run_id: digest.optional(),
    contract: ingestionContractSchema.nullable(),
    layout: z.object({
      format,
      tables: z.array(z.object({ name: z.string().optional(), headers: z.array(z.string()) })),
    }),
    questions: z.array(question),
    matches: z.array(
      z.object({
        field: z.string(),
        key: z.boolean(),
        locations: z.array(column).optional(),
      }),
    ),
  }),
  run: z.object({
    proposal_id: digest,
    source_id: digest,
    source_sha256: digest,
    status: z.enum(["held", "eligible", "ready", "rejected"]),
    rows_read: summary.rows_read,
    rows_held: summary.rows_read,
    controls: summary.controls,
    totals: z.record(z.string(), z.string()),
    contract_sha256: digest.optional(),
    engine_version: engine.optional(),
    acceptance_id: digest.optional(),
  }),
  acceptance: z.strictObject({
    operation: z.literal("accept"),
    decision: z.literal("accept"),
    actor,
    run_id: digest,
    proposal_id: digest,
    source_id: digest,
    version: z.string().min(1).max(100),
    reason: z.string().trim().min(1).max(500),
    contract_sha256: digest,
    engine_version: engine,
  }),
};
export type MappingReceipt<K extends keyof typeof mappingRecordSchemas> = z.output<
  (typeof mappingRecordSchemas)[K]
>;
