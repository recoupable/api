import { z } from "zod";

export const packInspectionSchema = z.strictObject({
  passed: z.boolean(),
  reason: z.string().min(1).max(3000),
});
