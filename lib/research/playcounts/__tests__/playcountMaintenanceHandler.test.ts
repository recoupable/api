import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { playcountMaintenanceHandler } from "../playcountMaintenanceHandler";
import { validateCronRequest } from "@/lib/internal/validateCronRequest";
import { start } from "workflow/api";
import { songstatsBackfillWorkflow } from "@/app/workflows/songstatsBackfillWorkflow";
import { startDueMonthlySnapshots } from "../startDueMonthlySnapshots";
import { reclaimStaleSongstatsBackfillRows } from "@/lib/supabase/songstats_backfill_queue/updateSongstatsBackfillQueue";

vi.mock("@/lib/networking/getCorsHeaders", () => ({ getCorsHeaders: vi.fn(() => ({})) }));
vi.mock("@/lib/internal/validateCronRequest", () => ({ validateCronRequest: vi.fn() }));
vi.mock("workflow/api", () => ({ start: vi.fn() }));
vi.mock("@/app/workflows/songstatsBackfillWorkflow", () => ({
  songstatsBackfillWorkflow: vi.fn(),
}));
vi.mock("../startDueMonthlySnapshots", () => ({ startDueMonthlySnapshots: vi.fn() }));
vi.mock("@/lib/supabase/songstats_backfill_queue/updateSongstatsBackfillQueue", () => ({
  reclaimStaleSongstatsBackfillRows: vi.fn(),
}));

const req = () => new NextRequest("http://x/api/internal/playcount-maintenance");

describe("playcountMaintenanceHandler", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("PLAYCOUNT_MAINTENANCE_ENABLED", "true");
    vi.mocked(validateCronRequest).mockReturnValue(null as never);
    vi.mocked(start).mockResolvedValue({ runId: "run_1" } as never);
    vi.mocked(startDueMonthlySnapshots).mockResolvedValue({ started: 1, blocked: 0, deferred: 0 });
    vi.mocked(reclaimStaleSongstatsBackfillRows).mockResolvedValue(5);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([undefined, "", "false", "1", "TRUE"])(
    "reports paused before reclaim or dispatch without explicit enablement (%s)",
    async enabled => {
      vi.stubEnv("PLAYCOUNT_MAINTENANCE_ENABLED", enabled);
      const res = await playcountMaintenanceHandler(req());
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({
        status: "error",
        message: "Playcount maintenance is paused",
      });
      expect(reclaimStaleSongstatsBackfillRows).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      expect(startDueMonthlySnapshots).not.toHaveBeenCalled();
    },
  );

  it("redacts reclaim failures and stops before dispatch", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(reclaimStaleSongstatsBackfillRows).mockRejectedValue(new Error("synthetic failure"));
    const res = await playcountMaintenanceHandler(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ status: "error", message: "Internal error" });
    expect(start).not.toHaveBeenCalled();
    expect(startDueMonthlySnapshots).not.toHaveBeenCalled();
  });

  it("reports partial progress when a monthly capture hits its cap", async () => {
    vi.mocked(startDueMonthlySnapshots).mockResolvedValue({ started: 0, blocked: 1, deferred: 0 });
    const res = await playcountMaintenanceHandler(req());
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({
      status: "error",
      reclaimed: 5,
      backfill_run_id: "run_1",
      monthly_snapshots_started: 0,
      monthly_snapshots_blocked: 1,
    });
  });

  it("reclaims rows before starting a bounded scheduled drain and reports the count", async () => {
    const order: string[] = [];
    vi.mocked(reclaimStaleSongstatsBackfillRows).mockImplementation(async () => {
      order.push("reclaim");
      return 5;
    });
    vi.mocked(start).mockImplementation(async () => {
      order.push("drain");
      return { runId: "run_1" } as never;
    });

    const res = await playcountMaintenanceHandler(req());

    expect(order).toEqual(["reclaim", "drain"]);
    expect(start).toHaveBeenCalledWith(songstatsBackfillWorkflow, ["scheduled"]);
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      status: "success",
      reclaimed: 5,
      backfill_run_id: "run_1",
      monthly_snapshots_started: 1,
    });
  });

  it("authenticates before disclosing the pause", async () => {
    vi.stubEnv("PLAYCOUNT_MAINTENANCE_ENABLED", undefined);
    vi.mocked(validateCronRequest).mockReturnValue(
      NextResponse.json({ status: "error" }, { status: 401 }) as never,
    );
    const res = await playcountMaintenanceHandler(req());
    expect(res.status).toBe(401);
    expect(reclaimStaleSongstatsBackfillRows).not.toHaveBeenCalled();
  });
});
