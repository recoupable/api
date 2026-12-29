import { type NextRequest, NextResponse } from "next/server";
import { start } from "workflow/api";
import { validateCronRequest } from "@/lib/internal/validateCronRequest";
import { songstatsBackfillWorkflow } from "@/app/workflows/songstatsBackfillWorkflow";
import { startDueMonthlySnapshots } from "@/lib/research/playcounts/startDueMonthlySnapshots";
import { reclaimStaleSongstatsBackfillRows } from "@/lib/supabase/songstats_backfill_queue/updateSongstatsBackfillQueue";
import { messageErrorResponse } from "@/lib/networking/messageErrorResponse";
import { getCorsHeaders } from "@/lib/networking/getCorsHeaders";

/**
 * GET /api/internal/playcount-maintenance — daily Vercel Cron entrypoint:
 * starts the Songstats backfill drain workflow and re-runs due monthly
 * snapshot series. Cron-only (CRON_SECRET bearer).
 *
 * @param request - The incoming HTTP request.
 * @returns The JSON response.
 */
export async function playcountMaintenanceHandler(request: NextRequest): Promise<NextResponse> {
  const denied = validateCronRequest(request);
  if (denied) return denied;

  // Reclaiming rows also makes them eligible for other drains. Keep the opt-in
  // ahead of every write, even if a provider is already configured.
  if (process.env.PLAYCOUNT_MAINTENANCE_ENABLED !== "true") {
    return messageErrorResponse("Playcount maintenance is paused", 503);
  }

  try {
    // Return transiently-failed / orphaned rows to `pending` before draining, so
    // tracks that 429'd in a prior run get retried instead of being stranded.
    const reclaimed = await reclaimStaleSongstatsBackfillRows();
    const run = await start(songstatsBackfillWorkflow, ["scheduled"]);
    const monthly = await startDueMonthlySnapshots();

    return NextResponse.json(
      {
        status: monthly.blocked ? "error" : "success",
        ...(monthly.blocked ? { message: "Monthly snapshot budget unavailable" } : {}),
        reclaimed,
        backfill_run_id: run.runId,
        monthly_snapshots_started: monthly.started,
        monthly_snapshots_blocked: monthly.blocked,
        monthly_snapshots_deferred: monthly.deferred,
      },
      { status: monthly.blocked ? 429 : 202, headers: getCorsHeaders() },
    );
  } catch (error) {
    console.error("[ERROR] playcountMaintenanceHandler:", error);
    return NextResponse.json(
      { status: "error", message: "Internal error" },
      { status: 500, headers: getCorsHeaders() },
    );
  }
}
