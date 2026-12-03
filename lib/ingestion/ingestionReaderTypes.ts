import type { z } from "zod";
import type { ingestionContractSchema } from "./ingestionContractSchema";
import type { ingestionFormatSchema } from "./schemas";

export type IngestionContract = z.infer<typeof ingestionContractSchema>;
export type IngestionFormat = z.infer<typeof ingestionFormatSchema>;
export type Values = Record<string, string | null>;
export interface IngestionReader {
  id: string;
  version: string;
  read(bytes: Uint8Array, contract: IngestionContract): SourceRow[] | Promise<SourceRow[]>;
}
export interface SourceRow {
  source_row: number;
  source_sheet?: string;
  source_page?: number;
  values: Values;
}
export type SheetCoverage =
  | { name: string; role: "data"; rows_read: number }
  | { name: string; role: "control" }
  | { name: string; role: "ignore"; reason: string };
export interface SourceControl {
  field: string;
  expected: string;
  tolerance: string;
  where: Record<string, string>;
  source_sheet?: string;
  source_cell?: string;
}
export interface ReadSource {
  rows: SourceRow[];
  controls?: SourceControl[];
  sheets?: SheetCoverage[];
}
