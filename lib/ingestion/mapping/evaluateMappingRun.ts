import { getIngestionEngineVersion } from "../getIngestionEngineVersion";
import { INGESTION_REVIEW_LIMIT as reportLimit } from "../const";
import { hashIngestionBytes } from "../hashIngestionBytes";
import { hashIngestionValue } from "../hashIngestionValue";
import { runIngestionPipeline } from "../runIngestionPipeline";
import type { IngestionFormat, IngestionIssue } from "../types";
import { inspectIngestionSource } from "./inspectIngestionSource";
import { mappingLayout, type MappingQuestion } from "./mappingLayout";
import type { MappingReceipt } from "./mappingRecordSchemas";
import type { RunSummary } from "./mappingRecords";
import { mappingRowKey } from "./mappingRowKey";
import { summarizeMappingRows } from "./summarizeMappingRows";

/** Run the frozen contract, retaining bounded review evidence, never publishing records. */
export async function evaluateMappingRun(
  proposal: MappingReceipt<"proposal">,
  source: { bytes: Uint8Array; format: IngestionFormat; source_sha256: string },
  replay: boolean,
  previous?: RunSummary,
) {
  const { contract, target } = proposal;
  const { format, bytes, source_sha256 } = source;
  const changes = replay
    ? mappingLayout(
        format,
        await inspectIngestionSource(bytes, format, target),
        target,
        proposal.layout,
      )
    : { drift: [], questions: [] };
  const questions = new Map<string, MappingQuestion>();
  const ask = (q: MappingQuestion) => questions.set(JSON.stringify(q), q);
  for (const q of [...proposal.questions, ...changes.drift, ...changes.questions]) ask(q);
  const mappingBlocked = questions.size > 0;
  // Suppress missing-column symptoms while retaining independent value errors.
  const removed = new Set(
    changes.drift
      .filter(q => q.code === "COLUMN_REMOVED")
      .map(q => JSON.stringify([q.source_sheet, q.source])),
  );
  const missingFields = new Set<string>();
  const missingKeys = new Set<string | undefined>();
  for (const match of proposal.matches) {
    for (const location of match.locations ?? []) {
      if (!removed.has(JSON.stringify([location.source_sheet, location.source]))) continue;
      missingFields.add(JSON.stringify([location.source_sheet, match.field]));
      if (match.key) missingKeys.add(location.source_sheet);
    }
  }
  const unmapped =
    changes.drift.some(q => q.code === "COLUMN_ADDED") ||
    proposal.questions.some(q => q.code === "COLUMN_UNMAPPED");
  const held = new Set<string>();
  let globalHold = mappingBlocked;
  const track = (issue: IngestionIssue) => {
    const { row, ...question } = issue;
    const sheet = issue.source_sheet ?? target.sheet;
    if (row !== undefined) held.add(mappingRowKey(sheet, row));
    else globalHold = true;
    if (issue.code === "UNMAPPED_COLUMN" && unmapped) return;
    if (issue.code === "KEY_REQUIRED" && missingKeys.has(sheet)) return;
    if (
      issue.code === "VALUE_INVALID_OR_MISSING" &&
      missingFields.has(JSON.stringify([sheet, issue.field]))
    )
      return;
    ask(question);
  };
  const result = contract ? await runIngestionPipeline(bytes, format, contract, track) : null;
  const ready = result?.status === "ready" && !mappingBlocked;
  const status = ready
    ? replay
      ? "ready"
      : "eligible"
    : result?.status === "rejected" && !changes.drift.length
      ? "rejected"
      : "held";
  return {
    status,
    source_sha256,
    ...summarizeMappingRows(contract, result, globalHold, held),
    ...(previous ? { previous } : {}),
    ...(contract
      ? {
          contract_sha256: hashIngestionValue(contract),
          engine_version: getIngestionEngineVersion(contract),
        }
      : {}),
    ...(ready && replay && result?.gold
      ? { gold_sha256: hashIngestionBytes(Buffer.from(JSON.stringify(result.gold))) }
      : {}),
    issues: result?.issues.slice(0, reportLimit) ?? [],
    issue_count: result?.issue_count ?? 0,
    questions: [...questions.values()].slice(0, reportLimit),
    question_count: questions.size,
    drift: changes.drift.slice(0, reportLimit),
    drift_count: changes.drift.length,
  };
}
