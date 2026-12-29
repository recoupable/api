import type { createFeedAccess } from "./createFeedAccess";
import { eventSchema, type FeedEvent } from "./feedEventSchemas";
import { feedPeriods } from "./feedPeriods";
import { limits, rangeSchema, versionSchema } from "./feedSchemas";
import type { Delivery, FeedContext, Period } from "./types";

function validateBinding(ctx: FeedContext, period: Period, event: FeedEvent, via: Delivery["via"]) {
  if (
    event.source_id !== ctx.registration.source_id ||
    event.feed_id !== ctx.registration.feed_id ||
    event.period !== period.period
  )
    throw new Error("Feed delivery does not match registration or period");
  return { ctx, period, delivery: { event, via } };
}

export type ValidatedDelivery = ReturnType<typeof validateBinding>;

/** Bind inputs to an authorized registration before any receipt or source operation. */
export function createFeedIntakeValidators(access: ReturnType<typeof createFeedAccess>) {
  return {
    async validateDelivery(input: unknown) {
      const event = eventSchema.parse(input);
      const { ctx, date } = await access.forPeriod(event.feed_id, event.period);
      return validateBinding(ctx, date, event, "event");
    },
    async validateBackfill(input: unknown) {
      const range = rangeSchema.parse(input);
      const ctx = await access.open(range.feed_id);
      const periods = feedPeriods(ctx.registration, ctx.now(), range, limits.backfill_periods);
      return { ctx, periods };
    },
    validateLookup(ctx: FeedContext, period: Period, input: unknown) {
      return validateBinding(ctx, period, eventSchema.parse(input), "backfill");
    },
    async validateResume(input: unknown) {
      const { feed_id, period, revision } = versionSchema.parse(input);
      const { ctx, date } = await access.forPeriod(feed_id, period);
      return { ctx, date, revision };
    },
  };
}
