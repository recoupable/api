import supabase from "../serverClient";
import { Tables } from "@/types/database.types";

const PAGE_SIZE = 1000;

/**
 * Select snapshot job rows with optional filters — by account (per-org cap
 * window), creation lower bound, and schedule (due monthly re-runs).
 *
 * @param params.id - Optional snapshot id filter
 * @param params.account - Optional account filter
 * @param params.catalog - Optional catalog filter (runs materialized into a catalog)
 * @param params.catalogs - Optional multi-catalog filter, for list reads that
 *   would otherwise issue one query per catalog
 * @param params.createdAfter - Optional inclusive created_at lower bound (ISO)
 * @param params.schedule - Optional schedule filter ("once" | "monthly")
 * @param params.limit - Optional maximum rows to return (newest-first)
 * @param params.requireComplete - Read all pages and verify the total for decisions
 *   that cannot use a truncated result. Incompatible with limit.
 * @returns Matching rows newest-first (ties broken by id so limited reads are
 *   stable across requests), or [] if none exist
 * @throws Error on query error — a database failure must never read as "no
 *   rows" (the empty-vs-error conflation class, chat#1965)
 */
export async function selectPlaycountSnapshots({
  id,
  account,
  catalog,
  catalogs,
  createdAfter,
  schedule,
  limit,
  requireComplete = false,
}: {
  id?: string;
  account?: string;
  catalog?: string;
  catalogs?: string[];
  createdAfter?: string;
  schedule?: string;
  limit?: number;
  requireComplete?: boolean;
}): Promise<Tables<"playcount_snapshots">[]> {
  if (requireComplete && limit !== undefined) {
    throw new Error("Complete playcount snapshot reads cannot specify a limit");
  }

  let query = supabase
    .from("playcount_snapshots")
    .select("*", requireComplete ? { count: "exact" } : {})
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });

  if (id) query = query.eq("id", id);
  if (account) query = query.eq("account", account);
  if (catalog) query = query.eq("catalog", catalog);
  if (catalogs) {
    if (!catalogs.length) return [];
    query = query.in("catalog", catalogs);
  }
  if (schedule) query = query.eq("schedule", schedule);
  if (createdAfter) query = query.gte("created_at", createdAfter);
  if (limit) query = query.limit(limit);

  const rows = new Map<string, Tables<"playcount_snapshots">>();
  let total: number | undefined;
  do {
    const { data, error, count } = await (requireComplete
      ? query.range(rows.size, rows.size + PAGE_SIZE - 1)
      : query);
    if (error) {
      throw new Error(`Failed to fetch playcount_snapshots: ${error.message}`);
    }
    if (!requireComplete) return data ?? [];

    // The server may cap each page below PAGE_SIZE. Only the exact count
    // establishes completion. Reject shifts or gaps instead of using a subtotal.
    if (
      !data ||
      count === null ||
      !Number.isSafeInteger(count) ||
      (total !== undefined && count !== total) ||
      rows.size + data.length > count ||
      (data.length === 0 && rows.size < count)
    ) {
      throw new Error("Incomplete playcount snapshot results");
    }
    total = count;
    for (const row of data) {
      if (!row.id || rows.has(row.id)) throw new Error("Inconsistent playcount snapshot results");
      rows.set(row.id, row);
    }
  } while (rows.size < total);

  return [...rows.values()];
}
