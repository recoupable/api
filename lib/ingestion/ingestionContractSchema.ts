import { ingestionWorkbookSchema } from "./ingestionWorkbookSchema";
import { z } from "zod";
import {
  ingestionColumnNameSchema as name,
  ingestionDecimalSchema as decimal,
  ingestionFieldSchema as field,
} from "./ingestionFieldSchema";
export const ingestionContractSchema = z
  .strictObject({
    version: z.string().min(1).max(100),
    fields: z.array(field).min(1).max(100),
    business_keys: z.array(name).max(20).default([]),
    workbook: ingestionWorkbookSchema.optional(),
    sheet: z.string().min(1).max(200).optional(),
    header_row: z.number().int().min(1).max(1000).default(1),
    records_path: z.array(z.string().min(1).max(100)).max(10).default([]),
    delimiter: z.enum([",", ";", "\t", "|"]).default(","),
    ignored_columns: z.array(z.string().min(1).max(200)).max(100).default([]),
    controls: z
      .array(
        z.strictObject({
          field: name,
          expected: decimal,
          tolerance: decimal.default("0"),
          where: z.record(name, z.string().max(2000)).default({}),
        }),
      )
      .max(100)
      .default([]),
    aggregate: z
      .strictObject({ group_by: z.array(name).max(20), sums: z.array(name).min(1).max(20) })
      .optional(),
    text_table: z
      .strictObject({
        review_ref: z.string().min(1).max(200),
        separator: z
          .string()
          .min(1)
          .max(10)
          .refine(s => !/[\r\n]/.test(s), "A separator cannot contain line breaks"),
      })
      .optional(),
  })
  .superRefine((c, ctx) => {
    const names = c.fields.map(f => f.name);
    const sources = c.fields.flatMap(f => (f.source === undefined ? [] : [f.source]));
    if (new Set(names).size !== names.length || new Set(sources).size !== sources.length)
      ctx.addIssue({ code: "custom", message: "Field names and source columns must be unique" });
    if (
      c.ignored_columns.some(n => sources.includes(n)) ||
      new Set(c.ignored_columns).size !== c.ignored_columns.length
    )
      ctx.addIssue({ code: "custom", message: "Ignored columns cannot be mapped or duplicated" });
    const sheetChecks = (c.workbook?.sheets ?? []).flatMap(s =>
      s.role === "control" ? s.checks : [],
    );
    if (c.workbook) {
      if (
        c.sheet !== undefined ||
        c.header_row !== 1 ||
        c.records_path.length ||
        c.text_table ||
        c.delimiter !== ","
      )
        ctx.addIssue({
          code: "custom",
          message: "Workbook packages define their layout per worksheet",
        });
      if (c.controls.length + sheetChecks.length > 100)
        ctx.addIssue({ code: "custom", message: "At most 100 controls per package" });
      for (const s of c.workbook.sheets) {
        if (s.role !== "data") continue;
        const targets = Object.values(s.columns);
        if (
          targets.length > 100 ||
          new Set(targets).size !== targets.length ||
          targets.some(target => !sources.includes(target) && !c.ignored_columns.includes(target))
        )
          ctx.addIssue({
            code: "custom",
            message: "Sheet aliases must map to distinct declared source or ignored columns",
          });
      }
    }
    const controls = [...c.controls, ...sheetChecks];
    const references = [
      ...c.business_keys,
      ...controls.flatMap(r => [r.field, ...Object.keys(r.where)]),
      ...(c.aggregate?.group_by ?? []),
      ...(c.aggregate?.sums ?? []),
    ];
    if (references.some(n => !names.includes(n)))
      ctx.addIssue({ code: "custom", message: "Unknown field reference" });
    const numeric = (n: string) =>
      c.fields.some(f => f.name === n && ["decimal", "integer"].includes(f.type));
    if (
      controls.some(r => !numeric(r.field) || r.tolerance.startsWith("-")) ||
      c.aggregate?.sums.some(n => !numeric(n))
    )
      ctx.addIssue({
        code: "custom",
        message: "Controls and sums need numeric fields and nonnegative tolerances",
      });
    const grouped = [...(c.aggregate?.group_by ?? []), ...(c.aggregate?.sums ?? [])];
    if (
      new Set(grouped).size !== grouped.length ||
      new Set(c.business_keys).size !== c.business_keys.length
    )
      ctx.addIssue({ code: "custom", message: "Duplicate key or aggregate reference" });
  });
