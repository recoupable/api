import { runIngestionPipeline, hashIngestionBytes } from "../portableIngestion";
import type { SourceRow } from "../types";
import { limits } from "./feedSchemas";
import { checkpointSchema, type Checkpoint } from "./feedEvidenceSchemas";
import type { FeedContext, Occurrence, ReadPage } from "./types";

/** Save the exact bytes before parsing. A checkpoint is durable only after both stage writes. */
export async function processFeedPage(
  ctx: FeedContext,
  occurrence: Occurrence,
  page: number,
  load?: ReadPage,
) {
  const { store, registration } = ctx;
  const { event } = occurrence;
  if (event.kind !== "data") throw new Error("Data occurrence required");
  const expected = event.pages[page];
  const path = `${occurrence.path}/${page}`;
  await ctx.recheck();
  // Read the marker first. A concurrent writer may complete after an earlier negative bronze read.
  const checkpoint = await store.read(`${path}/checkpoint.json`, checkpointSchema);
  let bytes = await store.bytes(`${path}/bronze`, expected.sha256);
  if (checkpoint) {
    if (!bytes || checkpoint.source_sha256 !== expected.sha256)
      throw new Error("Feed checkpoint integrity check failed");
    const silver = await store.bytes(`${path}/silver.json`, checkpoint.silver_sha256);
    if (
      !silver ||
      (checkpoint.gold_sha256 && !(await store.bytes(`${path}/gold.json`, checkpoint.gold_sha256)))
    )
      throw new Error("Feed stage integrity check failed");
    const records: SourceRow[] = JSON.parse(Buffer.from(silver).toString()).records;
    return { bytes, checkpoint, records };
  }

  if (!bytes) {
    if (!load) return null;
    let incoming: Uint8Array | undefined;
    try {
      incoming = await load({
        scope: ctx.scope,
        source_id: event.source_id,
        feed_id: event.feed_id,
        period: event.period,
        revision: event.revision,
        source_version: event.source_version,
        page,
        ...expected,
      });
    } catch {
      // Provider exceptions may contain credentials or data. Only expose a retryable code.
    }
    await ctx.recheck();
    const observed =
      incoming instanceof Uint8Array && incoming.length <= limits.page_bytes
        ? hashIngestionBytes(incoming)
        : null;
    if (
      !(incoming instanceof Uint8Array) ||
      incoming.length !== expected.bytes ||
      observed !== expected.sha256
    ) {
      await store.claim(`${path}/retry.json`, {
        code: incoming ? "PAGE_MISMATCH" : "PAGE_UNAVAILABLE",
        observed_at: ctx.now().toISOString(),
        actual_bytes: incoming instanceof Uint8Array ? incoming.length : null,
        actual_sha256: observed,
      });
      return null;
    }
    bytes = Buffer.from(incoming);
    await store.stage(`${path}/bronze`, bytes);
  }

  // Fixed totals apply to the complete occurrence, never to each individual page.
  const parsed = await runIngestionPipeline(bytes, "jsonl", {
    ...registration.contract,
    controls: [],
  });
  const silver = Buffer.from(JSON.stringify(parsed.silver));
  const gold = parsed.gold ? Buffer.from(JSON.stringify(parsed.gold)) : null;
  const result: Checkpoint = {
    source_sha256: expected.sha256,
    rows: parsed.rows_read,
    silver_sha256: hashIngestionBytes(silver),
    gold_sha256: gold ? hashIngestionBytes(gold) : null,
    issue: parsed.issues.length ? { ...parsed.issues[0], page } : null,
  };
  await ctx.recheck();
  await store.stage(`${path}/silver.json`, silver);
  if (gold) await store.stage(`${path}/gold.json`, gold);
  await store.write(`${path}/checkpoint.json`, checkpointSchema.parse(result));
  return { bytes, checkpoint: result, records: parsed.silver.records };
}
