import { z } from "zod";
import { ingestionContractSchema } from "./ingestionContractSchema";
import {
  ingestionKeySchema as key,
  ingestionSourceSchema,
  reviewedSourceSchema,
} from "./ingestionSourceSchema";
import { mappingRequestSchema } from "./mapping/mappingRequestSchema";

export const ingestionOperationSchema = z.discriminatedUnion("action", [
  z
    .strictObject({
      action: z.literal("create"),
      organization_id: z.uuid().optional(),
      dataset_id: z.uuid().optional(),
      idempotency_key: key,
      source: z.discriminatedUnion("kind", [
        ...ingestionSourceSchema.options,
        reviewedSourceSchema,
      ]),
      contract: ingestionContractSchema,
    })
    .refine(v => !v.dataset_id || !!v.organization_id, "Datasets require an organization"),
  z.strictObject({
    action: z.literal("mapping"),
    organization_id: z.uuid().optional(),
    request: mappingRequestSchema,
  }),
  z.strictObject({
    action: z.literal("datasets"),
    organization_id: z.uuid(),
    limit: z.number().int().min(1).max(50).default(25),
    after: z.uuid().optional(),
  }),
  z.strictObject({
    action: z.literal("imports"),
    organization_id: z.uuid(),
    dataset_id: z.uuid(),
    limit: z.number().int().min(1).max(50).default(25),
    after: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  }),
  z.strictObject({
    action: z.literal("records"),
    organization_id: z.uuid(),
    dataset_id: z.uuid(),
    job_id: z.string().regex(/^[a-f0-9]{64}$/),
    limit: z.number().int().min(1).max(100).default(25),
    after_row: z.number().int().min(0).max(10000).default(0),
  }),
  z.strictObject({
    action: z.literal("read"),
    organization_id: z.uuid().optional(),
    job_id: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({
    action: z.literal("artifact"),
    organization_id: z.uuid().optional(),
    job_id: z.string().regex(/^[a-f0-9]{64}$/),
    stage: z.enum(["bronze", "silver", "gold"]),
  }),
  z.strictObject({
    action: z.literal("deliver"),
    organization_id: z.uuid().optional(),
    job_id: z.string().regex(/^[a-f0-9]{64}$/),
    destination_id: key,
    gold_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
]);
