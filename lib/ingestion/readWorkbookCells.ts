import { INGESTION_MAX_ROWS, INGESTION_MAX_COLUMNS } from "./const";
import { workbookElements } from "./workbookElements";
interface Cell {
  "@_r": string;
  "@_t"?: string;
  v?: unknown;
  is?: unknown;
  f?: unknown;
}
interface Row {
  "@_r": string;
  c?: Cell | Cell[];
}
/** Validate physical coordinates, cell kinds and native string references before yielding each row. */
export function* readWorkbookCells(
  input: unknown,
  strings: string[],
  readText: (input: unknown) => string,
) {
  const worksheet = input as { worksheet?: { sheetData?: { row?: Row | Row[] } } };
  const rows = workbookElements(worksheet.worksheet?.sheetData?.row);
  if (rows.length > INGESTION_MAX_ROWS + 1000) throw new Error("ROW_LIMIT");
  const rowNumbers = new Set<number>();
  for (const row of rows) {
    const number = Number(row["@_r"]);
    if (!Number.isSafeInteger(number) || number < 1 || number > 1048576 || rowNumbers.has(number))
      throw new Error("ROW_INVALID");
    rowNumbers.add(number);
    const cells: string[] = [];
    const positions = new Set<number>();
    for (const cell of workbookElements(row.c)) {
      const match = /^([A-Z]+)(\d+)$/.exec(cell["@_r"] ?? "");
      const formula = Object.keys(cell).some(key => key === "f" || key.endsWith(":f"));
      if (
        !match ||
        Number(match[2]) !== number ||
        formula ||
        (cell.v !== undefined && typeof cell.v !== "string")
      )
        throw new Error("FORMULA_OR_CELL_INVALID");
      const column = [...match[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      if (column >= INGESTION_MAX_COLUMNS || positions.has(column)) throw new Error("COLUMN_LIMIT");
      positions.add(column);
      const type = cell["@_t"];
      if (type && !["s", "inlineStr", "str", "n", "b", "d"].includes(type))
        throw new Error("CELL_TYPE_UNSUPPORTED");
      if (
        (type === "inlineStr" && cell.v !== undefined) ||
        (type !== "inlineStr" && cell.is !== undefined)
      )
        throw new Error("FORMULA_OR_CELL_INVALID");
      let value =
        type === "inlineStr" ? readText(cell.is) : typeof cell.v === "string" ? cell.v : "";
      if (type === "s") {
        if (!/^\d+$/.test(value) || strings[Number(value)] === undefined)
          throw new Error("SHARED_STRING_INVALID");
        value = strings[Number(value)];
      }
      if (type === "b") {
        if (!["0", "1"].includes(value)) throw new Error("CELL_TYPE_UNSUPPORTED");
        value = value === "1" ? "true" : "false";
      }
      cells[column] = value;
    }
    yield { number, cells };
  }
}
