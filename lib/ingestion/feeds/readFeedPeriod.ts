import { hashIngestionValue } from "../hashIngestionValue";
import { checkpointSchema, resultSchema, retrySchema } from "./feedEvidenceSchemas";
import { feedOccurrences } from "./feedOccurrences";
import type { FeedContext, Occurrence, Period } from "./types";

async function summarize(ctx: FeedContext, period: Period, occurrence: Occurrence) {
  const { event, path, observed_at, via } = occurrence;
  const result = await ctx.store.read(`${path}/result.json`, resultSchema);
  if (result && result.receipt_sha256 !== hashIngestionValue(occurrence))
    throw new Error("Feed result integrity check failed");
  const expected = event.kind === "data" ? event.pages.length : 0;
  let pages = result ? expected : 0;
  let rows = result?.rows ?? 0;
  let issue = result?.issue ?? null;
  if (!result) {
    while (pages < expected) {
      const checkpoint = await ctx.store.read(`${path}/${pages}/checkpoint.json`, checkpointSchema);
      if (!checkpoint) break;
      rows += checkpoint.rows;
      pages++;
    }
    const reason =
      pages < expected ? await ctx.store.read(`${path}/${pages}/retry.json`, retrySchema) : null;
    issue = { code: reason?.code ?? "INTERRUPTED" };
  }
  const status: "held" | "ready" | "no_activity" = issue
    ? "held"
    : event.kind === "data"
      ? "ready"
      : "no_activity";
  return {
    revision: event.revision,
    source_version: event.source_version,
    via,
    observed_at,
    arrived_late: observed_at > period.due_at,
    ...(event.kind === "data"
      ? {
          source_sha256: event.source_sha256,
          expected_rows: event.expected_rows,
          expected_bytes: event.pages.reduce((sum, page) => sum + page.bytes, 0),
          bytes_completed: event.pages.slice(0, pages).reduce((sum, page) => sum + page.bytes, 0),
        }
      : { confirmation: event.confirmation }),
    pages_expected: expected,
    pages_completed: pages,
    next_page: pages < expected ? pages : null,
    rows,
    actual_sha256: result?.actual_sha256 ?? null,
    controls: result?.controls ?? [],
    status,
    issue,
    resumable: !result,
  };
}

/** Derive a single accepted revision by source order, independently of arrival and completion order. */
export async function readFeedPeriod(ctx: FeedContext, period: Period) {
  const history = await feedOccurrences(ctx, period.period);
  const occurrences = [];
  for (const receipt of history) occurrences.push(await summarize(ctx, period, receipt));
  occurrences.sort((a, b) => b.revision - a.revision);
  const latest = occurrences.at(0) ?? null;
  const selected = occurrences.find(o => o.status !== "held");
  const accepted = selected?.status === "ready" ? selected : null;
  const now = ctx.now().toISOString();
  const status = latest
    ? latest.status === "ready"
      ? "accepted"
      : latest.status
    : now >= period.missing_at
      ? "missing"
      : now > period.due_at
        ? "late"
        : "pending";
  const recovery =
    status === "held"
      ? latest?.resumable
        ? "Resume this revision from its checkpoint with the original source version."
        : "Review the issue and private evidence. Send corrected data as a new revision and source version."
      : status === "late" || status === "missing"
        ? "Backfill this period or obtain an explicit no-activity confirmation."
        : null;
  await ctx.recheck();
  return {
    ...period,
    status,
    reason: latest?.issue?.code ?? null,
    recovery,
    accepted,
    latest,
    occurrences,
  };
}
