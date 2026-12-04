import { INGESTION_MAX_BYTES } from "./const";
import { openIngestionWorkbook } from "./openIngestionWorkbook";

const MAX_SHEETS = 100;
const SAMPLE_ROWS = 5;
const SAMPLE_CELL_LENGTH = 200;

/** Show workbook layout evidence before drafting a versioned mapping. */
export function inspectIngestionWorkbook(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > INGESTION_MAX_BYTES) throw new Error("FILE_SIZE_INVALID");
  const book = openIngestionWorkbook(bytes, "2");
  if (!book.sheetNames.length || book.sheetNames.length > MAX_SHEETS)
    throw new Error("SHEET_LIMIT");
  if (new Set(book.sheetNames.map(book.pathFor)).size !== book.sheetNames.length)
    throw new Error("SHEET_COVERAGE_MISMATCH");

  return book.sheetNames.map(name => {
    const samples = [];
    try {
      for (const { number, cells } of book.rowsFor(name)) {
        if (!cells.some(Boolean)) continue;
        const values = Array.from(cells, value => Array.from(value ?? ""));
        samples.push({
          row: number,
          cells: values.map(value => value.slice(0, SAMPLE_CELL_LENGTH).join("")),
          clipped: values.some(value => value.length > SAMPLE_CELL_LENGTH),
        });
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
