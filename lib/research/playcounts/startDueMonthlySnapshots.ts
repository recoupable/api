import { start } from "workflow/api";
import { estimateSnapshotCostUsd } from "./estimateSnapshotCostUsd";
import { getMonthlySpendUsd } from "./getMonthlySpendUsd";
import { selectPlaycountSnapshots } from "@/lib/supabase/playcount_snapshots/selectPlaycountSnapshots";
import { insertPlaycountSnapshot } from "@/lib/supabase/playcount_snapshots/insertPlaycountSnapshot";
import { playcountSnapshotWorkflow } from "@/app/workflows/playcountSnapshotWorkflow";

const DUE_AFTER_DAYS = 30;

/**
 * Re-run due monthly snapshot series. A series is one (account, album set);
 * its latest run being older than 30 days makes it due — a fresh job row is
 * inserted (same inputs, new snapshot_id) and the capture workflow started.
 *
 * Only one eligible series starts per invocation. Other series remain due.
 * @returns Counts of started, budget-blocked and deferred series
 */
export async function startDueMonthlySnapshots() {
  const monthly = await selectPlaycountSnapshots({ schedule: "monthly", requireComplete: true });

  const latestBySeries = new Map<string, (typeof monthly)[number]>();
  for (const row of monthly) {
    const key = `${row.account}:${[...(row.album_ids ?? [])].sort().join(",")}`;
    const existing = latestBySeries.get(key);
    if (!existing || (row.created_at ?? "") > (existing.created_at ?? "")) {
      latestBySeries.set(key, row);
    }
  }

  const dueBefore = Date.now() - DUE_AFTER_DAYS * 24 * 60 * 60 * 1000;
  const due = [...latestBySeries.values()]
    .filter(row => Date.parse(row.created_at) <= dueBefore)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);

  // Recurring work needs an explicit positive cap. Do not inherit the
  // on-demand fallback or trust an old series' estimate.
  const capUsd = Number(process.env.SNAPSHOT_MONTHLY_CAP_USD);
  let blocked = 0;
  for (const last of due) {
    const albumCount = last.album_ids?.length ?? 0;
    if (!Number.isFinite(capUsd) || capUsd <= 0 || !albumCount) {
      blocked++;
      continue;
    }
    const snapshots = await selectPlaycountSnapshots({
      account: last.account,
      createdAfter: monthStart.toISOString(),
      requireComplete: true,
    });
    const estimatedCostUsd = estimateSnapshotCostUsd(albumCount);
    if (getMonthlySpendUsd(snapshots, monthStart).plus(estimatedCostUsd).gt(capUsd)) {
      blocked++;
      continue;
    }

    const row = await insertPlaycountSnapshot({
      account: last.account,
      catalog: last.catalog,
      album_ids: last.album_ids,
      isrcs: last.isrcs,
      platforms: last.platforms,
      schedule: "monthly",
      state: "queued",
      album_count: albumCount,
      estimated_cost_usd: estimatedCostUsd,
    });
    await start(playcountSnapshotWorkflow, [row.id]);
    return { started: 1, blocked, deferred: due.length - blocked - 1 };
  }
  return { started: 0, blocked, deferred: 0 };
}
