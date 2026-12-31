import { INGESTION_REVIEW_LIMIT as reportLimit } from "../const";
import { IngestionDecimal } from "../ingestionDecimal";
import type { IngestionContract, PipelineResult } from "../types";
import type { RunSummary } from "./mappingRecords";
import { mappingRowKey } from "./mappingRowKey";

/** Sum complete normalized columns, count all held rows and show held examples first. */
export function summarizeMappingRows(
  contract: IngestionContract | null,
  result: PipelineResult | null,
  globalHold: boolean,
  held: Set<string>,
) {
  const rows = result?.silver.records ?? [];
  const rows_read = result?.rows_read ?? 0;
  const totals: Record<string, string> = {};
  for (const field of contract?.fields ?? []) {
    if (field.type !== "integer" && field.type !== "decimal") continue;
    const amounts = rows.map(r => r.values[field.name]);
    totals[field.name] =
      amounts.length && amounts.every(v => typeof v === "string")
        ? amounts.reduce((total, value) => total.plus(value!), new IngestionDecimal(0)).toFixed()
        : "unavailable";
  }
  const dispositions = rows
    .map(({ source_row, source_sheet, source_page }) => ({
      source_row,
      ...(source_sheet ? { source_sheet } : {}),
      ...(source_page ? { source_page } : {}),
      status: globalHold || held.has(mappingRowKey(source_sheet, source_row)) ? "held" : "valid",
    }))
    .sort((a, b) => Number(b.status === "held") - Number(a.status === "held"))
    .slice(0, reportLimit);
  const summary: RunSummary = {
    rows_read,
    rows_held: globalHold ? rows_read : held.size,
    totals,
    controls: result?.controls ?? [],
  };
  return { ...summary, dispositions, dispositions_truncated: rows_read - dispositions.length };
}
