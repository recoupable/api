import { limits, type Registration } from "./feedSchemas";
import type { Period } from "./types";

const hour = 60 * 60 * 1000;

/** Cadence is anchored to the first UTC calendar date. Reject an invalid range before any lookup. */
export function feedPeriods(
  feed: Registration,
  now: Date,
  range?: { from: string; through: string },
  limit: number = limits.coverage_periods,
): Period[] {
  const start = Date.parse(feed.starts_on);
  const step = (feed.cadence === "weekly" ? 7 : 1) * 24 * hour;
  const last = start + Math.floor((now.getTime() - start) / step) * step;
  if (!range && last < start) return [];
  const from = range
    ? Date.parse(range.from)
    : Math.max(start, last - (feed.lookback_periods - 1) * step);
  const through = range ? Date.parse(range.through) : last;
  const count = (through - from) / step + 1;
  if (
    from < start ||
    through > last ||
    from > through ||
    (from - start) % step !== 0 ||
    !Number.isInteger(count) ||
    count > limit
  )
    throw new Error("Invalid feed period range");
  return Array.from({ length: count }, (_, i) => {
    const time = from + step * i;
    const due = time + feed.due_hour_utc * hour;
    return {
      period: new Date(time).toISOString().slice(0, 10),
      due_at: new Date(due).toISOString(),
      missing_at: new Date(due + feed.missing_after_hours * hour).toISOString(),
    };
  });
}
