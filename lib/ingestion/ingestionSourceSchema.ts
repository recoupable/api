import { z } from "zod";
import { INGESTION_MAX_BYTES } from "./const";
import { ingestionFormatSchema } from "./ingestionFormatSchema";

export const ingestionKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);
export const ingestionSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("inline"),
    filename: z
      .string()
      .min(1)
      .max(200)
      .refine(
        name => !name.includes("\0") && name.isWellFormed(),
        "Filename must contain valid Unicode without NUL",
      ),
    format: ingestionFormatSchema,
    content_base64: z
      .string()
      .min(4)
      .max(4 * Math.ceil(INGESTION_MAX_BYTES / 3))
      .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
      .refine(
        data => Buffer.byteLength(data, "base64") <= INGESTION_MAX_BYTES,
        "Source size limit",
      ),
  }),
  z.strictObject({ kind: z.literal("connector"), connector_id: ingestionKeySchema }),
]);
export const ingestionDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const reviewedSourceSchema = z.strictObject({
  kind: z.literal("reviewed"),
  run_id: ingestionDigestSchema,
});
