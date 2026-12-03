import { ingestionCellReferenceSchema } from "./ingestionCellReferenceSchema";
import { z } from "zod";
import { ingestionColumnNameSchema, ingestionDecimalSchema } from "./ingestionFieldSchema";
const sheetName = z.string().min(1).max(200);
const heading = z.string().min(1).max(200);
const control = z.strictObject({
  cell: ingestionCellReferenceSchema,
  field: ingestionColumnNameSchema,
  where: z.record(ingestionColumnNameSchema, z.string().max(2000)).default({}),
  tolerance: ingestionDecimalSchema.default("0"),
});
export const ingestionWorkbookSchema = z
  .strictObject({
    sheets: z
      .array(
        z.discriminatedUnion("role", [
          z.strictObject({
            name: sheetName,
            role: z.literal("data"),
            header_row: z.number().int().min(1).max(1000).default(1),
            columns: z.record(heading, heading).default({}),
          }),
          z.strictObject({
            name: sheetName,
            role: z.literal("control"),
            checks: z.array(control).min(1).max(100),
          }),
          z.strictObject({
            name: sheetName,
            role: z.literal("ignore"),
            reason: z.string().trim().min(1).max(200),
          }),
        ]),
      )
      .min(1)
      .max(100),
  })
  .refine(
    v =>
      new Set(v.sheets.map(s => s.name)).size === v.sheets.length &&
      v.sheets.some(s => s.role === "data"),
    "Declare every worksheet once and at least one data sheet",
  );
