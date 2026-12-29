import { z } from "zod";
import { ingestionFormatSchema } from "./ingestionFormatSchema";

export const ingestionKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);
export const ingestionSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("inline"),
    filename: z.string().min(1).max(200),
    format: ingestionFormatSchema,
    content_base64: z
      .string()
      .min(4)
      .max(2796204)
      .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
  }),
  z.strictObject({ kind: z.literal("connector"), connector_id: ingestionKeySchema }),
]);
export const ingestionDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const reviewedSourceSchema = z.strictObject({
  kind: z.literal("reviewed"),
  run_id: ingestionDigestSchema,
});
