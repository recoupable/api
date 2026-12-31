import { feedOccurrences } from "./feedOccurrences";
import { checkpointSchema, retrySchema } from "./feedEvidenceSchemas";
import type { FeedContext, Period } from "./types";

/** Return the original event and its per-page evidence without exposing storage locations or rows. */
export async function readFeedReceipt(ctx: FeedContext, period: Period, revision: number) {
  const history = await feedOccurrences(ctx, period.period);
  const occurrence = history.find(o => o.event.revision === revision);
  if (!occurrence) throw new Error("Feed occurrence not found");
  const { path, ...receipt } = occurrence;
  const checkpoints = [];
  if (receipt.event.kind === "data") {
    for (const [page, expected] of receipt.event.pages.entries()) {
      const key = `${path}/${page}`;
      const checkpoint = await ctx.store.read(`${key}/checkpoint.json`, checkpointSchema);
      const first_failure = await ctx.store.read(`${key}/retry.json`, retrySchema);
      if (!checkpoint) {
        await ctx.recheck();
        return { ...receipt, checkpoints, pending: { page, first_failure } };
      }
      if (checkpoint.source_sha256 !== expected.sha256)
        throw new Error("Feed checkpoint integrity check failed");
      checkpoints.push({ page, ...checkpoint, first_failure });
    }
  }
  await ctx.recheck();
  return { ...receipt, checkpoints, pending: null };
}
