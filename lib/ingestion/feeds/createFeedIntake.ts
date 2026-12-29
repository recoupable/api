import type { createFeedAccess } from "./createFeedAccess";
import { feedOccurrences } from "./feedOccurrences";
import { feedPeriods } from "./feedPeriods";
import { eventSchema } from "./feedEventSchemas";
import { limits, rangeSchema, versionSchema } from "./feedSchemas";
import { processFeedOccurrence } from "./processFeedOccurrence";
import { readFeedPeriod } from "./readFeedPeriod";
import type { Delivery, FeedContext, LookupOccurrence, Period, ReadPage } from "./types";

async function receive(ctx: FeedContext, period: Period, delivery: Delivery, load?: ReadPage) {
  const { event } = delivery;
  if (
    event.source_id !== ctx.registration.source_id ||
    event.feed_id !== ctx.registration.feed_id ||
    event.period !== period.period
  )
    throw new Error("Feed delivery does not match registration or period");
  const history = await feedOccurrences(ctx, period.period, delivery);
  await processFeedOccurrence(ctx, history, event.revision, load);
  return readFeedPeriod(ctx, period);
}

/** Event notices, explicit backfills and recovery all process the same scoped occurrence. */
export function createFeedIntake(access: ReturnType<typeof createFeedAccess>) {
  return {
    async onDelivery(input: unknown, load?: ReadPage) {
      const event = eventSchema.parse(input);
      const { ctx, date } = await access.forPeriod(event.feed_id, event.period);
      return receive(ctx, date, { event, via: "event" }, load);
    },
    async backfill(input: unknown, lookup: LookupOccurrence, load?: ReadPage) {
      const range = rangeSchema.parse(input);
      const ctx = await access.open(range.feed_id);
      const periods = feedPeriods(ctx.registration, ctx.now(), range, limits.backfill_periods);
      const coverage = [];
      for (const period of periods) {
        await ctx.recheck();
        let found: unknown;
        try {
          found = await lookup({
            scope: ctx.scope,
            source_id: ctx.registration.source_id,
            feed_id: range.feed_id,
            period: period.period,
          });
        } catch {
          throw new Error(`Feed lookup failed for ${period.period}. Retry this range.`);
        }
        await ctx.recheck();
        coverage.push(
          found === null
            ? await readFeedPeriod(ctx, period)
            : await receive(
                ctx,
                period,
                { event: eventSchema.parse(found), via: "backfill" },
                load,
              ),
        );
      }
      return coverage;
    },
    async resume(input: unknown, load?: ReadPage) {
      const { feed_id, period, revision } = versionSchema.parse(input);
      const { ctx, date } = await access.forPeriod(feed_id, period);
      const history = await feedOccurrences(ctx, period);
      await processFeedOccurrence(ctx, history, revision, load, { replay: true });
      return readFeedPeriod(ctx, date);
    },
  };
}
