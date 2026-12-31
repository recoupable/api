import type { IngestionFormat } from "../types";
import type { InspectionTable } from "./inspectIngestionSource";
import type { MappingTarget } from "./mappingRequestSchema";

export interface MappingQuestion {
  code: string;
  detail?: string;
  field?: string;
  source?: string;
  source_sheet?: string;
  candidates?: string[];
}
export interface MappingLayout {
  format: IngestionFormat;
  tables: { name?: string; headers: string[] }[];
}

/** Compare physical names. Reordering a named column or sheet does not change its meaning. */
export function mappingLayout(
  format: IngestionFormat,
  tables: InspectionTable[],
  target: MappingTarget,
  prior?: MappingLayout,
) {
  const questions: MappingQuestion[] = [];
  const sheets: NonNullable<MappingTarget["workbook"]>["sheets"] =
    target.workbook?.sheets ??
    (target.sheet
      ? [{ name: target.sheet, role: "data", header_row: target.header_row, columns: {} }]
      : []);
  if (format === "xlsx" && !sheets.length) questions.push({ code: "WORKBOOK_ROLES_REQUIRED" });
  if (format !== "xlsx" && sheets.length) questions.push({ code: "WORKBOOK_FORMAT_REQUIRED" });
  const layout: MappingLayout = {
    format,
    tables: tables.map(t => {
      const sheet = sheets.find(s => s.name === t.name);
      const location = t.name ? { source_sheet: t.name } : {};
      if (t.name && !sheet) questions.push({ code: "SHEET_UNDECLARED", ...location });
      if (t.issue && sheet?.role !== "ignore") questions.push({ code: t.issue, ...location });
      const data = !t.name || sheet?.role === "data";
      if (data && !t.headers.length && !t.issue)
        questions.push({ code: "HEADER_INVALID", ...location });
      return { ...(t.name ? { name: t.name } : {}), headers: data ? [...t.headers].sort() : [] };
    }),
  };
  for (const sheet of sheets)
    if (!tables.some(t => t.name === sheet.name))
      questions.push({ code: "SHEET_MISSING", source_sheet: sheet.name });
  const drift: MappingQuestion[] = [];
  if (prior) {
    if (prior.format !== format) drift.push({ code: "FORMAT_CHANGED" });
    for (const table of layout.tables) {
      const before = prior.tables.find(t => t.name === table.name);
      const location = table.name ? { source_sheet: table.name } : {};
      if (!before) {
        drift.push({ code: "SHEET_ADDED", ...location });
        continue;
      }
      for (const source of table.headers)
        if (!before.headers.includes(source))
          drift.push({ code: "COLUMN_ADDED", source, ...location });
      for (const source of before.headers)
        if (!table.headers.includes(source))
          drift.push({ code: "COLUMN_REMOVED", source, ...location });
    }
    for (const table of prior.tables)
      if (!layout.tables.some(t => t.name === table.name))
        drift.push({ code: "SHEET_REMOVED", ...(table.name ? { source_sheet: table.name } : {}) });
  }
  return { layout, questions, drift, sheets };
}
