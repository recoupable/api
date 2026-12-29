import { parse as csv } from "csv-parse/sync";
import { z } from "zod";
import type { IngestionContract, SourceRow } from "./types";
import { INGESTION_MAX_ROWS, INGESTION_MAX_COLUMNS } from "./const";

/** Read delimited rows and preserve the physical line of each record. */
export function readIngestionDelimited(
  bytes: Uint8Array,
  format: "csv" | "tsv",
  contract: Pick<IngestionContract, "header_row" | "delimiter">,
): SourceRow[] {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  const rows = z
    .array(
      z.object({
        record: z.array(z.string()).max(INGESTION_MAX_COLUMNS),
        info: z.object({ lines: z.number().int().positive() }),
      }),
    )
    .max(INGESTION_MAX_ROWS + 1000)
    .parse(
      csv(text, {
        delimiter: format === "tsv" ? "\t" : contract.delimiter,
        bom: true,
        skip_empty_lines: true,
        max_record_size: 100000,
        info: true,
        relax_column_count: true,
      }),
    );
  const startLine = (r: (typeof rows)[number]) =>
    r.info.lines - r.record.reduce((n, v) => n + (v.match(/\r\n|\r|\n/g)?.length ?? 0), 0);
  const headerIndex = rows.findIndex(r => startLine(r) === contract.header_row);
  const header = rows[headerIndex]?.record;
  if (
    !header?.length ||
    header.length > INGESTION_MAX_COLUMNS ||
    header.some(s => !s) ||
    new Set(header).size !== header.length
  )
    throw new Error("HEADER_INVALID");
  if (rows.length - headerIndex - 1 > INGESTION_MAX_ROWS) throw new Error("ROW_LIMIT");
  return rows.slice(headerIndex + 1).map(({ record: cells, info }) => {
    if (cells.length !== header.length) throw new Error("ROW_WIDTH_INVALID");
    if (cells.every((v, i) => v === header[i])) throw new Error("REPEATED_HEADER");
    return {
      source_row:
        info.lines - cells.reduce((n, cell) => n + (cell.match(/\r\n|\r|\n/g)?.length ?? 0), 0),
      values: Object.fromEntries(header.map((name, c) => [name, cells[c]])),
    };
  });
}
