import { INGESTION_MAX_ROWS } from "./const";
import { ingestionDecimalSchema } from "./ingestionFieldSchema";
import { openIngestionWorkbook } from "./openIngestionWorkbook";
import { readWorkbookTable } from "./readWorkbookTable";
import type {
  IngestionContract,
  ReadSource,
  SheetCoverage,
  SourceControl,
  SourceRow,
} from "./types";

/** Account for every tab and collect literal workbook controls separately from detail rows. */
export function readWorkbookPackage(
  bytes: Uint8Array,
  contract: IngestionContract & { workbook: NonNullable<IngestionContract["workbook"]> },
): ReadSource {
  const book = openIngestionWorkbook(bytes);
  const names = new Set(book.sheetNames);
  if (
    names.size !== book.sheetNames.length ||
    names.size !== contract.workbook.sheets.length ||
    contract.workbook.sheets.some(s => !names.has(s.name))
  )
    throw new Error("SHEET_COVERAGE_MISMATCH");
  // Two sheet labels pointing at the same worksheet would count its rows twice.
  if (new Set(book.sheetNames.map(book.pathFor)).size !== names.size)
    throw new Error("SHEET_COVERAGE_MISMATCH");
  const required = contract.fields.flatMap(field =>
    field.source === undefined ? [] : [field.source],
  );
  const allowed = new Set([...required, ...contract.ignored_columns]);
  const sheets: SheetCoverage[] = [];
  const rows: SourceRow[] = [];
  const controls: SourceControl[] = [];
  for (const sheet of contract.workbook.sheets) {
    if (sheet.role === "ignore") {
      sheets.push(sheet);
      continue;
    }
    const input = book.rowsFor(sheet.name);
    if (sheet.role === "data") {
      const records = readWorkbookTable(input, sheet.name, sheet.header_row, sheet.columns, {
        limit: INGESTION_MAX_ROWS - rows.length,
        required,
        allowed,
      });
      rows.push(...records);
      sheets.push({ name: sheet.name, role: "data", rows_read: records.length });
      continue;
    }
    const values = new Map<string, string>();
    const wanted = new Map<number, { column: number; cell: string }[]>();
    for (const check of sheet.checks) {
      const [, letters, number] = /^([A-Z]+)(\d+)$/.exec(check.cell)!;
      const column = [...letters].reduce((v, letter) => v * 26 + letter.charCodeAt(0) - 64, 0) - 1;
      const row = Number(number);
      const targets = wanted.get(row) ?? [];
      targets.push({ column, cell: check.cell });
      wanted.set(row, targets);
    }
    for (const { number, cells } of input) {
      for (const target of wanted.get(number) ?? []) {
        const raw = cells[target.column];
        if (ingestionDecimalSchema.safeParse(raw).success) values.set(target.cell, raw);
      }
    }
    for (const check of sheet.checks) {
      const expected = values.get(check.cell);
      if (expected === undefined) throw new Error("CONTROL_CELL_INVALID");
      controls.push({
        field: check.field,
        where: check.where,
        tolerance: check.tolerance,
        expected,
        source_sheet: sheet.name,
        source_cell: check.cell,
      });
    }
    sheets.push({ name: sheet.name, role: "control" });
  }
  return { rows, sheets, controls };
}
