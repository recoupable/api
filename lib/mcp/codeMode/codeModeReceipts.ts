import { z } from "zod";
import { releaseCaseOperationSchemas } from "@/lib/context/releaseCaseOperationSchemas";

export const requestKeySchema = releaseCaseOperationSchemas[3].shape.idempotency_key;
export const stepReceipt = z.strictObject({
  stepId: z.uuid(),
  state: z.literal("saved"),
  receiptRef: z.uuid(),
  readbackRef: z.uuid(),
});
export const runReceipt = z.strictObject({
  runId: z.uuid(),
  state: z.enum(["running", "completed", "failed", "unknown"]),
  steps: z.array(stepReceipt).max(8),
});
export const admissionReceipt = runReceipt
  .extend({ lease: z.uuid().optional() })
  .refine(run => !run.lease || (run.state === "running" && !run.steps.length));
export type RunReceipt = z.infer<typeof runReceipt>;
