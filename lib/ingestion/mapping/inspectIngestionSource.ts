import { clipIngestionSample } from "../clipIngestionSample";
import { INGESTION_MAX_BYTES, INGESTION_MAX_COLUMNS } from "../const";
import { inspectIngestionWorkbook } from "../inspectIngestionWorkbook";
import { readIngestionDelimited } from "../readIngestionDelimited";
import { readIngestionJson } from "../readIngestionJson";
import { readIngestionPdf } from "../readIngestionPdf";
import type { IngestionFormat, IngestionContract } from "../types";
import { inspectionLayoutSchema } from "./mappingRequestSchema";

export interface InspectionTable {
  name?: string;
  headers: string[];
  samples: { row: number; cells: (string | null)[]; clipped: boolean; page?: number }[];
  issue?: string;
}
type Layout = Partial<
  Pick<
    IngestionContract,
    "delimiter" | "header_row" | "records_path" | "text_table" | "workbook" | "sheet"
  >
>;

/** Use the core readers. Only structural names and bounded physical samples leave inspection. */
async function inspect(
  bytes: Uint8Array,
  format: IngestionFormat,
  input: Layout,
): Promise<InspectionTable[]> {
  if (!bytes.length || bytes.length > INGESTION_MAX_BYTES) throw new Error("FILE_SIZE_INVALID");
  const { header_row, delimiter, records_path, text_table, workbook, sheet } = input;
  const layout = inspectionLayoutSchema.parse({
    header_row,
    delimiter,
    records_path,
    text_table,
    sheet,
  });
  if (format === "xlsx") {
    const starts = new Map<string, number>();
    if (layout.sheet) starts.set(layout.sheet, layout.header_row);
    for (const sheet of workbook?.sheets ?? [])
      if (sheet.role === "data") starts.set(sheet.name, sheet.header_row);
    return inspectIngestionWorkbook(bytes, starts, layout.sheet ? "1" : "2").map(tab => {
      const header = tab.samples.find(s => s.row === (starts.get(tab.name) ?? 1));
      return {
        ...tab,
        headers: header?.cells ?? [],
        ...(header?.clipped && starts.has(tab.name) ? { issue: "HEADER_TOO_LONG" } : {}),
      };
    });
  }
  const rows =
    format === "csv" || format === "tsv"
      ? readIngestionDelimited(bytes, format, layout)
      : format === "json" || format === "jsonl"
        ? readIngestionJson(bytes, format, layout)
        : await readIngestionPdf(bytes, layout);
  const names = new Set<string>();
  for (const row of rows)
    for (const name of Object.keys(row.values)) {
      if (!name || name.length > 200) throw new Error("HEADER_INVALID");
      names.add(name);
      if (names.size > INGESTION_MAX_COLUMNS) throw new Error("COLUMN_LIMIT");
    }
  const headers = [...names];
  const samples = rows.slice(0, 5).map(row => {
    let clipped = false;
    const cells = headers.map(name => {
      const value = row.values[name];
      if (value == null) return null;
      const cell = clipIngestionSample(value);
      clipped ||= cell.clipped;
      return cell.sample;
    });
    return {
      row: row.source_row,
      cells,
      clipped,
      ...(row.source_page ? { page: row.source_page } : {}),
    };
  });
  return [{ headers, samples }];
}

/** Preserve safe diagnostics even when the supplied layout cannot be read. */
export async function inspectIngestionSource(
  bytes: Uint8Array,
  format: IngestionFormat,
  input: Layout = {},
): Promise<InspectionTable[]> {
  try {
    const tables = await inspect(bytes, format, input);
    if (Buffer.byteLength(JSON.stringify(tables)) > 512 * 1024)
      return tables.map(t => ({ ...t, headers: [], samples: [], issue: "INSPECTION_SIZE_LIMIT" }));
    return tables;
  } catch (error) {
    const issue =
      error instanceof Error && /^[A-Z_]{1,64}$/.test(error.message)
        ? error.message
        : "SOURCE_UNREADABLE_OR_UNSUPPORTED";
    return [{ headers: [], samples: [], issue }];
  }
}
