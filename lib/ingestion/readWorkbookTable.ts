import { INGESTION_MAX_ROWS } from "./const";
import type { SourceRow } from "./types";

/** Map a worksheet's header and retain the original worksheet and physical row numbers. */
export function readWorkbookTable(
  rows: Iterable<{ number: number; cells: string[] }>,
  sheet: string,
  headerRow: number,
  aliases: Record<string, string> = {},
  packageRules?: { limit: number; required: string[]; allowed: Set<string> },
): SourceRow[] {
  let header: string[] | undefined;
  const output: SourceRow[] = [];
  for (const { number, cells } of rows) {
    if (number < headerRow) continue;
    if (number === headerRow) {
      header = Array.from({ length: cells.length }, (_, i) => cells[i] ?? "");
      if (!header.length || header.some(n => !n) || new Set(header).size !== header.length)
        throw new Error("HEADER_INVALID");
      for (const source of Object.keys(aliases)) {
        if (!header.includes(source)) throw new Error("MAPPED_HEADER_MISSING");
      }
      header = header.map(name => (Object.hasOwn(aliases, name) ? aliases[name] : name));
      if (new Set(header).size !== header.length) throw new Error("HEADER_MAPPING_COLLISION");
      continue;
    }
    if (!header || cells.slice(header.length).some(v => v !== ""))
      throw new Error("ROW_WIDTH_INVALID");
    if (!cells.some(v => v !== "")) continue;
    if (packageRules && output.length >= packageRules.limit) throw new Error("ROW_LIMIT");
    output.push({
      source_row: number,
      source_sheet: sheet,
      values: Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])),
    });
  }
  if (!header) throw new Error("HEADER_INVALID");
  if (output.length > INGESTION_MAX_ROWS) throw new Error("ROW_LIMIT");
  if (
    packageRules &&
    !output.length &&
    (packageRules.required.some(name => !header!.includes(name)) ||
      header.some(name => !packageRules.allowed.has(name)))
  )
    throw new Error("EMPTY_SHEET_SCHEMA_MISMATCH");
  return output;
}
