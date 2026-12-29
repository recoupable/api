import { parse as json } from "lossless-json";
import type { IngestionContract, SourceRow, Values } from "./types";
import { INGESTION_MAX_ROWS, INGESTION_MAX_COLUMNS } from "./const";

/** Preserve native JSON number tokens as text until a contract assigns their type. */
export function readIngestionJson(
  bytes: Uint8Array,
  format: "json" | "jsonl",
  contract: Pick<IngestionContract, "records_path">,
): SourceRow[] {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  const jsonLines: { line: string; number: number }[] = [];
  if (format === "jsonl") {
    let number = 0;
    for (const [line] of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
      number++;
      if (!line.trim()) continue;
      if (jsonLines.length === INGESTION_MAX_ROWS) throw new Error("RECORDS_INVALID");
      jsonLines.push({ line, number });
    }
  }
  const parsed: unknown =
    format === "jsonl"
      ? jsonLines.map(({ line }) => json(line, undefined, n => n))
      : json(text, undefined, n => n);
  let selected: unknown = parsed;
  for (const part of contract.records_path) {
    if (!selected || typeof selected !== "object" || !Object.hasOwn(selected, part))
      throw new Error("RECORDS_PATH_INVALID");
    selected = (selected as Record<string, unknown>)[part];
  }
  if (!Array.isArray(selected) || selected.length > INGESTION_MAX_ROWS)
    throw new Error("RECORDS_INVALID");
  return selected.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("RECORD_INVALID");
    if (Object.keys(item).length > INGESTION_MAX_COLUMNS) throw new Error("COLUMN_LIMIT");
    const values: Values = Object.create(null);
    for (const [key, value] of Object.entries(item)) {
      if (value !== null && !["string", "boolean"].includes(typeof value))
        throw new Error("NESTED_VALUE_UNSUPPORTED");
      if ([key, value].some(v => typeof v === "string" && (v.includes("\0") || !v.isWellFormed())))
        throw new Error("TEXT_INVALID");
      values[key] = value === null ? null : String(value);
    }
    return { source_row: format === "jsonl" ? jsonLines[index].number : index + 1, values };
  });
}
