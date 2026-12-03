import type { z } from "zod";
import type { ingestionWorkbookSchema } from "./ingestionWorkbookSchema";
interface WorkbookMapping {
  workbook?: z.infer<typeof ingestionWorkbookSchema>;
  sheet?: string;
  header_row: number;
  records_path: string[];
  text_table?: unknown;
  delimiter: string;
  ignored_columns: string[];
}
/** Check selectors and aliases across a workbook and its shared mapping. */
export function validateWorkbookMapping(
  c: WorkbookMapping,
  sources: string[],
  controlCount: number,
  ctx: z.RefinementCtx,
) {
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
    if (controlCount > 100)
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
}
