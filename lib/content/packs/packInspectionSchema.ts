import { z } from "zod";
import { hasPackTextContent } from "./hasPackTextContent";

export const packInspectionSchema = z.strictObject({
  passed: z.boolean(),
  reason: z.string().min(1).max(3000).refine(hasPackTextContent),
});
