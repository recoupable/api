import { readWorkbookTable } from "./readWorkbookTable";
import { openIngestionWorkbook } from "./openIngestionWorkbook";
import type { IngestionContract, SourceRow } from "./types";

/** Read one explicitly selected XLSX sheet using the original engine contract. */
export function readIngestionWorkbook(bytes: Uint8Array, contract: IngestionContract): SourceRow[] {
  const book = openIngestionWorkbook(bytes, "1");
  if (!contract.sheet && book.sheetNames.length !== 1) throw new Error("SHEET_SELECTION_REQUIRED");
  const sheet = contract.sheet ?? book.sheetNames[0];
  if (!sheet) throw new Error("SHEET_NOT_FOUND");
  return readWorkbookTable(book.rowsFor(sheet), sheet, contract.header_row);
}
