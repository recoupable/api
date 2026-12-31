import { createHash } from "node:crypto";
import { evaluateIngestionControls } from "../evaluateIngestionControls";
import { hashIngestionValue } from "../hashIngestionValue";
import type { SourceRow } from "../types";
import { limits } from "./feedSchemas";
import { resultSchema, type FeedIssue, type FeedResult } from "./feedEvidenceSchemas";
import { processFeedPage } from "./processFeedPage";
import type { FeedContext, Occurrence, ReadPage } from "./types";

/** Process one page at a time. Only the final marker can qualify a replacement for selection. */
export async function processFeedOccurrence(
  ctx: FeedContext,
  history: Occurrence[],
  revision: number,
  load?: ReadPage,
  { replay = false } = {},
) {
  const index = history.findIndex(o => o.event.revision === revision);
  const occurrence = history[index];
  if (!occurrence) throw new Error("Feed occurrence not found");
  const { event, path } = occurrence;
  const completed = await ctx.store.read(`${path}/result.json`, resultSchema);
  if (completed && !replay) return;
  const { contract } = ctx.registration;
  let issue: FeedIssue | null = null;
  let rows = 0;
  let actual: string | null = null;
  let controls: FeedResult["controls"] = [];
  if (event.kind === "no_activity") {
    // Arrival order is fixed by the receipt log, even during concurrent processing.
    if (history.slice(0, index).some(o => o.event.kind === "data" && o.event.revision < revision))
      issue = { code: "NO_ACTIVITY_CONFLICT" };
  } else {
    const digest = createHash("sha256");
    const keys = new Set<string>();
    const subtotals = contract.controls.map((): SourceRow[] => []);
    for (let page = 0; page < event.pages.length; page++) {
      const capture = await processFeedPage(ctx, occurrence, page, load);
      if (!capture) {
        if (completed) throw new Error("Completed feed evidence unavailable");
        return;
      }
      const { bytes, checkpoint, records } = capture;
      digest.update(bytes);
      rows += checkpoint.rows;
      if (page < event.pages.length - 1 && bytes.at(-1) !== 10)
        issue ??= { code: "PAGE_BOUNDARY_INVALID", page };
      issue ??= checkpoint.issue;
      if (rows > limits.rows) issue ??= { code: "ROW_LIMIT", page };
      if (issue) continue; // Still capture and hash the remaining originals.
      if (contract.business_keys.length) {
        for (const row of records) {
          const key = hashIngestionValue(contract.business_keys.map(k => row.values[k]));
          if (keys.has(key)) {
            issue = { code: "DUPLICATE_KEY", page, row: row.source_row };
            break;
          }
          keys.add(key);
        }
      }
      // Combine exact per-page subtotals. No matches contribute nothing, a matched null fails.
      evaluateIngestionControls(records, contract.controls).forEach((check, i) => {
        const filter = Object.entries(contract.controls[i].where);
        if (
          check.actual === "unavailable" &&
          !records.some(row => filter.every(([key, value]) => row.values[key] === value))
        )
          return;
        subtotals[i].push({
          source_row: page + 1,
          values: { [check.field]: check.actual === "unavailable" ? null : check.actual },
        });
      });
    }
    actual = digest.digest("hex");
    if (actual !== event.source_sha256) issue ??= { code: "SOURCE_DIGEST_MISMATCH" };
    if (rows !== event.expected_rows) issue ??= { code: "ROW_COUNT_MISMATCH" };
    if (!issue) {
      controls = contract.controls.map(
        (control, i) => evaluateIngestionControls(subtotals[i], [{ ...control, where: {} }])[0],
      );
      const failed = controls.find(check => !check.passed);
      if (failed) issue = { code: "CONTROL_FAILED", field: failed.field };
    }
  }
  const result: FeedResult = {
    receipt_sha256: hashIngestionValue(occurrence),
    actual_sha256: actual,
    rows,
    controls,
    issue,
  };
  await ctx.recheck();
  // Schema order keeps the exact immutable bytes stable after reading a persisted issue.
  await ctx.store.write(`${path}/result.json`, resultSchema.parse(result));
}
