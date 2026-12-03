import { getIngestionEngineVersion } from "./getIngestionEngineVersion";
import Decimal from "decimal.js";
import { readIngestionRows } from "./readIngestionRows";
import { normalizeIngestionValue } from "./normalizeIngestionValue";
import { ingestionContractSchema } from "./ingestionContractSchema";
import { INGESTION_MAX_ARTIFACT_BYTES } from "./const";
import type {
  IngestionContract,
  IngestionFormat,
  IngestionReader,
  PipelineResult,
  SourceRow,
  SourceControl,
  Values,
} from "./types";

/** Produce immutable silver and eligible gold; no financial rows are silently discarded. */
export async function runIngestionPipeline(
  bytes: Uint8Array,
  format: IngestionFormat | IngestionReader,
  input: IngestionContract,
): Promise<PipelineResult> {
  const contract = ingestionContractSchema.parse(input);
  const D = Decimal.clone({ precision: 150 });
  const result: Omit<PipelineResult, "status" | "gold"> = {
    rows_read: 0,
    silver: { records: [] },
    controls: [],
    issues: [],
    issue_count: 0,
  };
  const stop = (status: "held" | "rejected"): PipelineResult => ({ ...result, status, gold: null });
  const issue = (value: PipelineResult["issues"][number]) => {
    result.issue_count++;
    if (result.issues.length < 1000) result.issues.push(value);
  };
  let rows: SourceRow[];
  const controls: SourceControl[] = [...contract.controls];
  try {
    const read = await readIngestionRows(bytes, format, contract);
    rows = read.rows;
    if (read.sheets) result.silver.sheets = read.sheets;
    if (read.controls) controls.push(...read.controls);
  } catch (error) {
    const code =
      error instanceof Error && /^[A-Z_]{1,64}$/.test(error.message)
        ? error.message
        : "SOURCE_UNREADABLE_OR_UNSUPPORTED";
    issue({ code });
    return stop("rejected");
  }
  if (!rows.length) {
    issue({ code: "NO_RECORDS" });
    return stop("rejected");
  }
  result.rows_read = rows.length;
  // The first record replaces the empty array with no leading comma.
  let outputBytes = Buffer.byteLength(JSON.stringify(result.silver)) - 1;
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
      result.silver.records = [];
      return stop("rejected");
    }
    result.silver.records.push(normalized);
  }
  for (const control of controls) {
    const records = result.silver.records.filter(r =>
      Object.entries(control.where).every(([k, v]) => r.values[k] === v),
    );
    const values = records.map(r => r.values[control.field]);
    const valid = records.length > 0 && values.every(v => typeof v === "string");
    const actual = valid
      ? values.reduce((n, value) => n.plus(value!), new D(0)).toFixed()
      : "unavailable";
    const passed = valid && new D(actual).minus(control.expected).abs().lte(control.tolerance);
    result.controls.push({
      field: control.field,
      expected: control.expected,
      actual,
      passed,
      ...(control.source_sheet
        ? { source_sheet: control.source_sheet, source_cell: control.source_cell }
        : {}),
    });
    if (!passed) issue({ code: "CONTROL_FAILED", field: control.field });
  }
  if (result.issues.length) {
    return stop("held");
  }
  let records = result.silver.records.map(r => r.values);
  if (contract.aggregate) {
    const groups = new Map<string, Values>();
    for (const row of records) {
      const key = JSON.stringify(contract.aggregate.group_by.map(k => row[k]));
      const group =
        groups.get(key) ??
        Object.fromEntries([
          ...contract.aggregate.group_by.map(k => [k, row[k]]),
          ...contract.aggregate.sums.map(k => [k, "0"]),
        ]);
      for (const name of contract.aggregate.sums) {
        if (row[name] === null) {
          issue({ code: "NULL_AGGREGATE", field: name });
          return stop("held");
        }
        group[name] = new D(group[name]!).plus(row[name]!).toFixed();
      }
      groups.set(key, group);
    }
    records = [...groups.values()];
  }
  const gold = {
    engine_version:
      typeof format === "string"
        ? getIngestionEngineVersion(contract)
        : `1/${format.id}@${format.version}`,
    contract_version: contract.version,
    records,
    field_types: Object.fromEntries(
      contract.fields
        .filter(
          f =>
            !contract.aggregate ||
            [...contract.aggregate.group_by, ...contract.aggregate.sums].includes(f.name),
        )
        .map(f => [f.name, f.type]),
    ),
  };
  if (Buffer.byteLength(JSON.stringify(gold)) > INGESTION_MAX_ARTIFACT_BYTES) {
    issue({ code: "OUTPUT_SIZE_LIMIT" });
    result.silver = { records: [] };
    return stop("rejected");
  }
  return { ...result, status: "ready", gold };
}
