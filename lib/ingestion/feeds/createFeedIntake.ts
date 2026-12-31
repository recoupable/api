import type { createFeedAccess } from "./createFeedAccess";
import { createFeedIntakeValidators, type ValidatedDelivery } from "./createFeedIntakeValidators";
import { feedOccurrences } from "./feedOccurrences";
import { processFeedOccurrence } from "./processFeedOccurrence";
import { readFeedPeriod } from "./readFeedPeriod";
import type { FeedContext, LookupOccurrence, Period, ReadPage } from "./types";

async function receive({ ctx, period, delivery }: ValidatedDelivery, load?: ReadPage) {
  const history = await feedOccurrences(ctx, period.period, delivery);
  await processFeedOccurrence(ctx, history, delivery.event.revision, load);
  return readFeedPeriod(ctx, period);
}

async function lookupPeriod(ctx: FeedContext, period: Period, lookup: LookupOccurrence) {
  await ctx.recheck();
  let found: unknown;
  try {
    found = await lookup({
      scope: ctx.scope,
      source_id: ctx.registration.source_id,
      feed_id: ctx.registration.feed_id,
      period: period.period,
    });
  } catch {
    throw new Error(`Feed lookup failed for ${period.period}. Retry this range.`);
  }
  await ctx.recheck();
  return found;
}

/** Event notices, explicit backfills and recovery all process the same scoped occurrence. */
export function createFeedIntake(access: ReturnType<typeof createFeedAccess>) {
  const { validateDelivery, validateBackfill, validateLookup, validateResume } =
    createFeedIntakeValidators(access);
  return {
    async onDelivery(input: unknown, load?: ReadPage) {
      return receive(await validateDelivery(input), load);
    },
    async backfill(input: unknown, lookup: LookupOccurrence, load?: ReadPage) {
      const { ctx, periods } = await validateBackfill(input);
      const coverage = [];
      for (const period of periods) {
        const found = await lookupPeriod(ctx, period, lookup);
        coverage.push(
          found === null
            ? await readFeedPeriod(ctx, period)
            : await receive(validateLookup(ctx, period, found), load),
        );
      }
      return coverage;
    },
    async resume(input: unknown, load?: ReadPage) {
      const { ctx, date, revision } = await validateResume(input);
      const history = await feedOccurrences(ctx, date.period);
      await processFeedOccurrence(ctx, history, revision, load, { replay: true });
      return readFeedPeriod(ctx, date);
    },
  };
}
