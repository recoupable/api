import { z } from "zod";
import { INGESTION_MAX_REVIEW_BYTES } from "../const";
import { getMappingContractInput } from "./getMappingContractInput";
import { ingestionContractSchema } from "../ingestionContractSchema";
import { ingestionFieldSchema } from "../ingestionFieldSchema";
import { ingestionDigestSchema as digest, ingestionSourceSchema } from "../ingestionSourceSchema";

const reason = z.string().trim().min(1).max(500);
const heading = z.string().min(1).max(200);
const contract = ingestionContractSchema.shape;
export const inspectionLayoutSchema = z.strictObject({
  sheet: contract.sheet,
  header_row: contract.header_row,
  delimiter: contract.delimiter,
  records_path: contract.records_path,
  text_table: contract.text_table,
});

// A target can omit a source while it is being mapped. Only the existing contract can execute.
const targetField = z
  .strictObject({
    ...ingestionFieldSchema.shape,
    aliases: z.array(heading).max(20).default([]),
    unit: z.string().trim().min(1).max(80).optional(),
    critical: z.boolean().default(false),
    evidence_ref: reason
      .optional()
      .describe(
        "Independent reference for the reviewed source or literal and its meaning or unit.",
      ),
  })
  .refine(
    f => f.constant === undefined || (f.source === undefined && !f.aliases.length),
    "A constant cannot also select a source or aliases",
  );

const targetInput = z
  .strictObject({
    ...inspectionLayoutSchema.shape,
    version: contract.version,
    fields: z.array(targetField).min(1).max(100),
    business_keys: contract.business_keys,
    controls: contract.controls,
    aggregate: contract.aggregate,
    workbook: contract.workbook,
    exclusions: z
      .array(z.strictObject({ source: heading, reason }))
      .max(100)
      .default([]),
  })
  .refine(t => !t.sheet || !t.workbook, "Choose sheet or workbook");
export type MappingTarget = z.infer<typeof targetInput>;

// Reject impossible receipts before reading the source. The final write also counts
// the physical layout, inferred headings, matches and questions.
export const mappingTargetSchema = targetInput.refine(target => {
  const contract = getMappingContractInput(target);
  return Buffer.byteLength(JSON.stringify({ target, contract })) <= INGESTION_MAX_REVIEW_BYTES;
}, "Mapping record size limit");

export const mappingRequestSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("inspect"),
    source: z.discriminatedUnion("kind", [
      ...ingestionSourceSchema.options,
      z.strictObject({ kind: z.literal("job"), job_id: digest }),
    ]),
    layout: inspectionLayoutSchema.optional(),
  }),
  z.strictObject({
    operation: z.literal("propose"),
    source_id: digest,
    target: mappingTargetSchema,
  }),
  z.strictObject({ operation: z.literal("dry_run"), proposal_id: digest }),
  z.strictObject({
    operation: z.literal("revise"),
    run_id: digest,
    target: mappingTargetSchema,
    reason,
  }),
  z.strictObject({ operation: z.literal("accept"), run_id: digest, reason }),
  z.strictObject({
    operation: z.literal("replay"),
    acceptance_id: digest,
    source_id: digest.optional(),
  }),
]);

export type MappingRequest = z.infer<typeof mappingRequestSchema>;
