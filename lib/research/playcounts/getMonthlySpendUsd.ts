import Decimal from "decimal.js";
import type { Tables } from "@/types/database.types";

/**
 * Scraper spend for the current calendar month, in USD. Keep estimates
 * decimal through the cap comparison so a full page of small charges
 * cannot round a capture at the cap over it.
 *
 * The caller's snapshot lookup can reach into the previous month (the reuse
 * window crosses the boundary), so rows are filtered by `monthStart` here
 * rather than relying on the query's lower bound (chat#1912 row 4).
 */
export function getMonthlySpendUsd(
  snapshots: Tables<"playcount_snapshots">[],
  monthStart: Date,
): Decimal {
  let total = new Decimal(0);
  for (const row of snapshots) {
    if (new Date(row.created_at) < monthStart) continue;
    const cost = row.estimated_cost_usd;
    if (cost === null || !Number.isFinite(cost) || cost < 0) {
      throw new Error("Invalid playcount snapshot cost estimate");
    }
    total = total.plus(cost);
  }
  return total;
}
