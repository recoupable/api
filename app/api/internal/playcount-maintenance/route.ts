import { NextRequest, NextResponse } from "next/server";
import { playcountMaintenanceHandler } from "@/lib/research/playcounts/playcountMaintenanceHandler";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

/**
 * GET /api/internal/playcount-maintenance — Vercel Cron entrypoint that
 * dispatches one backfill batch and up to one due monthly snapshot when
 * explicitly enabled. Cron-only (CRON_SECRET bearer).
 *
 * @param request - The incoming Next.js request.
 * @returns Dispatch counts and backfill run ID, or a non-success response when paused or blocked.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return playcountMaintenanceHandler(request);
}
