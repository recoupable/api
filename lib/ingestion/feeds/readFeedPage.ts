import type { z } from "zod";
import { feedOccurrences } from "./feedOccurrences";
import type { pageSchema } from "./feedSchemas";
import { checkpointSchema } from "./feedEvidenceSchemas";
import { readFeedPeriod } from "./readFeedPeriod";
import type { FeedContext, Period } from "./types";

/** Bronze and silver are evidence. Gold requires the caller's pinned revision to still be selected. */
export async function readFeedPage(
  ctx: FeedContext,
  period: Period,
  input: z.infer<typeof pageSchema>,
) {
  const { stage, revision, page } = input;
  const history = await feedOccurrences(ctx, period.period);
  const receipt = history.find(r => r.event.revision === revision);
  if (!receipt || receipt.event.kind !== "data" || !receipt.event.pages[page])
    throw new Error("Feed page not found");
  const path = `${receipt.path}/${page}`;
  const source = receipt.event.pages[page].sha256;
  const requireSelected = async () => {
    if ((await readFeedPeriod(ctx, period)).accepted?.revision !== revision)
      throw new Error("Feed revision is not accepted");
  };
  let bytes;
  if (stage === "bronze") {
    bytes = await ctx.store.bytes(`${path}/bronze`, source);
  } else {
    if (stage === "gold") await requireSelected();
    const checkpoint = await ctx.store.read(`${path}/checkpoint.json`, checkpointSchema);
    if (!checkpoint || checkpoint.source_sha256 !== source)
      throw new Error("Feed checkpoint integrity check failed");
    const sha256 = stage === "silver" ? checkpoint.silver_sha256 : checkpoint.gold_sha256;
    if (sha256) bytes = await ctx.store.bytes(`${path}/${stage}.json`, sha256);
  }
  if (!bytes) throw new Error("Feed page unavailable");
  // Selection can change during the artifact read. The period read also rechecks current access.
  if (stage === "gold") await requireSelected();
  else await ctx.recheck();
  return bytes;
}
