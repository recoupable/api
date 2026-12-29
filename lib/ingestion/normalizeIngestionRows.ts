import { normalizeIngestionValue } from "./normalizeIngestionValue";
import { INGESTION_MAX_ARTIFACT_BYTES } from "./const";
import type {
  IngestionContract,
  IngestionIssue,
  PipelineEvidence,
  SourceRow,
  Values,
} from "./types";

/** Normalize source rows and retain physical evidence within the artifact size limit. */
export function normalizeIngestionRows(
  rows: SourceRow[],
  contract: IngestionContract,
  silver: PipelineEvidence["silver"],
  issue: (value: IngestionIssue) => void,
): boolean {
  // The first record replaces the empty array with no leading comma.
  let outputBytes = Buffer.byteLength(JSON.stringify(silver)) - 1;
  const silverLimit = contract.workbook
    ? INGESTION_MAX_ARTIFACT_BYTES
    : INGESTION_MAX_ARTIFACT_BYTES - 1024 + outputBytes;
  const expected = new Set([
    ...contract.fields.flatMap(f => (f.source === undefined ? [] : [f.source])),
    ...contract.ignored_columns,
  ]);
  const keys = new Set<string>();
  for (const row of rows) {
    const location = contract.workbook
      ? { row: row.source_row, source_sheet: row.source_sheet }
      : { row: row.source_row };
    if (Object.keys(row.values).some(k => !expected.has(k)))
      issue({ code: "UNMAPPED_COLUMN", ...location });
    const values: Values = Object.create(null);
    for (const field of contract.fields) {
      try {
        if (field.source !== undefined && !Object.hasOwn(row.values, field.source))
          throw new Error("COLUMN_MISSING");
        values[field.name] = normalizeIngestionValue(
          field.constant ?? row.values[field.source!],
          field,
        );
        // Retain the observed value in silver and totals, even when policy holds the row.
        const value = values[field.name];
        if (field.allowed_values && value !== null && !field.allowed_values.includes(value))
          issue({ code: "VALUE_OUT_OF_POLICY", ...location, field: field.name });
      } catch {
        issue({
          code: "VALUE_INVALID_OR_MISSING",
          ...location,
          field: field.name,
        });
      }
    }
    if (
      contract.business_keys.length &&
      contract.business_keys.every(k => values[k] !== undefined && values[k] !== null)
    ) {
      const key = JSON.stringify(contract.business_keys.map(k => values[k]));
      if (keys.has(key)) issue({ code: "DUPLICATE_KEY", ...location });
      keys.add(key);
    } else if (contract.business_keys.length) issue({ code: "KEY_REQUIRED", ...location });
    const normalized = { ...row, values };
    outputBytes += Buffer.byteLength(JSON.stringify(normalized)) + 1;
    if (outputBytes > silverLimit) {
      issue({ code: "OUTPUT_SIZE_LIMIT" });
      silver.records = [];
      return false;
    }
    silver.records.push(normalized);
  }
  return true;
}
