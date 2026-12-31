import { hashIngestionValue } from "../hashIngestionValue";
import { limits } from "./feedSchemas";
import { receiptSchema } from "./feedEventSchemas";
import type { Delivery, FeedContext, Occurrence } from "./types";

/** Atomic create on the next contiguous slot serializes racing claims without a mutable cursor. */
export async function feedOccurrences(ctx: FeedContext, period: string, delivery?: Delivery) {
  const history: Occurrence[] = [];
  let claimed = false;
  for (let i = 0; i < limits.versions_per_period; i++) {
    const path = `${period}/${i}`;
    const key = `${path}/receipt.json`;
    let receipt = await ctx.store.read(key, receiptSchema);
    if (!receipt && delivery && !claimed) {
      await ctx.recheck();
      await ctx.store.claim(key, {
        ...delivery,
        registration_sha256: ctx.registration_sha256,
        observed_at: ctx.now().toISOString(),
      });
      receipt = await ctx.store.read(key, receiptSchema);
      if (!receipt) throw new Error("Feed receipt unavailable");
    }
    if (!receipt) break;
    const event = receipt.event;
    if (
      receipt.registration_sha256 !== ctx.registration_sha256 ||
      event.feed_id !== ctx.registration.feed_id ||
      event.source_id !== ctx.registration.source_id ||
      event.period !== period
    )
      throw new Error("Feed receipt integrity check failed");
    history.push({ ...receipt, path });
    if (
      delivery &&
      (event.revision === delivery.event.revision ||
        event.source_version === delivery.event.source_version)
    ) {
      if (hashIngestionValue(event) !== hashIngestionValue(delivery.event))
        throw new Error("Feed source version conflict");
      claimed = true;
    }
  }
  if (delivery && !claimed) throw new Error("Feed period version limit");
  return history;
}
