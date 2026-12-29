import { clipIngestionSample } from "./clipIngestionSample";
import { INGESTION_MAX_BYTES } from "./const";
import { openIngestionWorkbook } from "./openIngestionWorkbook";

const MAX_SHEETS = 100;
const SAMPLE_ROWS = 5;

/** Show workbook layout evidence before drafting a versioned mapping. */
export function inspectIngestionWorkbook(
  bytes: Uint8Array,
  startRows?: ReadonlyMap<string, number>,
  version: "1" | "2" = "2",
) {
  if (!bytes.length || bytes.length > INGESTION_MAX_BYTES) throw new Error("FILE_SIZE_INVALID");
  const book = openIngestionWorkbook(bytes, version);
  if (!book.sheetNames.length || book.sheetNames.length > MAX_SHEETS)
    throw new Error("SHEET_LIMIT");
  if (new Set(book.sheetNames.map(book.pathFor)).size !== book.sheetNames.length)
    throw new Error("SHEET_COVERAGE_MISMATCH");

  return book.sheetNames.map(name => {
    const samples = [];
    try {
      for (const { number, cells } of book.rowsFor(name)) {
        if (number < (startRows?.get(name) ?? 1)) continue;
        if (!cells.some(Boolean)) continue;
        let clipped = false;
        const values = Array.from(cells, value => {
          const cell = clipIngestionSample(value ?? "");
          clipped ||= cell.clipped;
          return cell.sample;
        });
        samples.push({ row: number, cells: values, clipped });
        if (samples.length === SAMPLE_ROWS) break;
      }
    } catch (error) {
      const issue =
        error instanceof Error && /^[A-Z_]{1,64}$/.test(error.message)
          ? error.message
          : "SHEET_SAMPLE_UNAVAILABLE";
      return { name, samples, issue };
    }
    return { name, samples };
  });
}
