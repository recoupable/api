import { buildIngestionGold } from "./buildIngestionGold";
import { readIngestionRows } from "./readIngestionRows";
import { normalizeIngestionRows } from "./normalizeIngestionRows";
import { evaluateIngestionControls } from "./evaluateIngestionControls";
import { ingestionContractSchema } from "./ingestionContractSchema";
import { INGESTION_MAX_ARTIFACT_BYTES } from "./const";
import type {
  IngestionContract,
  IngestionFormat,
  IngestionReader,
  PipelineResult,
  SourceRow,
  SourceControl,
} from "./types";

/** Produce immutable silver and eligible gold; no financial rows are silently discarded. */
export async function runIngestionPipeline(
  bytes: Uint8Array,
  format: IngestionFormat | IngestionReader,
  input: IngestionContract,
  onIssue?: (value: PipelineResult["issues"][number]) => void,
): Promise<PipelineResult> {
  const contract = ingestionContractSchema.parse(input);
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
    onIssue?.(value);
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
  if (!normalizeIngestionRows(rows, contract, result.silver, issue)) return stop("rejected");
  result.controls = evaluateIngestionControls(result.silver.records, controls);
  for (const check of result.controls)
    if (!check.passed) issue({ code: "CONTROL_FAILED", field: check.field });
  if (result.issues.length) {
    return stop("held");
  }
  const gold = buildIngestionGold(result.silver.records, contract, format);
  if ("issue" in gold) {
    issue(gold.issue);
    return stop("held");
  }
  if (Buffer.byteLength(JSON.stringify(gold)) > INGESTION_MAX_ARTIFACT_BYTES) {
    issue({ code: "OUTPUT_SIZE_LIMIT" });
    result.silver.records = [];
    return stop("rejected");
  }
  return { ...result, status: "ready", gold };
}
