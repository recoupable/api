import { z } from "zod";
import { INGESTION_MAX_BYTES, INGESTION_MAX_ROWS, INGESTION_MAX_COLUMNS } from "./const";
import { readIngestionDelimited } from "./readIngestionDelimited";
import { readIngestionJson } from "./readIngestionJson";
import { readIngestionWorkbook } from "./readIngestionWorkbook";
import { readWorkbookPackage } from "./readWorkbookPackage";
import { readIngestionPdf } from "./readIngestionPdf";
import type { IngestionContract, IngestionFormat, IngestionReader, ReadSource } from "./types";

type Reader = (bytes: Uint8Array, contract: IngestionContract) => ReadSource | Promise<ReadSource>;
const readers: Record<IngestionFormat, Reader> = {
  csv: (b, c) => ({ rows: readIngestionDelimited(b, "csv", c) }),
  tsv: (b, c) => ({ rows: readIngestionDelimited(b, "tsv", c) }),
  json: (b, c) => ({ rows: readIngestionJson(b, "json", c) }),
  jsonl: (b, c) => ({ rows: readIngestionJson(b, "jsonl", c) }),
  xlsx: (b, c) =>
    c.workbook
      ? readWorkbookPackage(b, { ...c, workbook: c.workbook })
      : { rows: readIngestionWorkbook(b, c) },
  pdf: async (b, c) => ({ rows: await readIngestionPdf(b, c) }),
};

const adapterRows = z
  .array(
    z.strictObject({
      source_row: z.number().int().positive(),
      source_sheet: z.string().min(1).max(200).optional(),
      source_page: z.number().int().positive().optional(),
      values: z
        .record(z.string(), z.string().nullable())
        .refine(values => Object.keys(values).length <= INGESTION_MAX_COLUMNS),
    }),
  )
  .max(INGESTION_MAX_ROWS);
/** Dispatch registered, bounded readers; package contracts require workbook bytes. */
export async function readIngestionRows(
  bytes: Uint8Array,
  format: IngestionFormat | IngestionReader,
  contract: IngestionContract,
): Promise<ReadSource> {
  if (!bytes.length || bytes.length > INGESTION_MAX_BYTES) throw new Error("FILE_SIZE_INVALID");
  if (contract.workbook && format !== "xlsx") throw new Error("WORKBOOK_FORMAT_REQUIRED");
  if (typeof format !== "string") {
    if (
      typeof format.id !== "string" ||
      typeof format.version !== "string" ||
      !/^[a-z][a-z0-9._-]{0,31}$/.test(format.id) ||
      !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(format.version) ||
      Object.hasOwn(readers, format.id)
    )
      throw new Error("READER_IDENTITY_INVALID");
    const result = adapterRows.safeParse(await format.read(bytes, contract));
    if (!result.success) throw new Error("READER_ROWS_INVALID");
    return { rows: result.data };
  }
  if (!Object.hasOwn(readers, format)) throw new Error("FORMAT_UNSUPPORTED");
  return readers[format](bytes, contract);
}
