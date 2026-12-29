import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { startDueMonthlySnapshots } from "../startDueMonthlySnapshots";

import { selectPlaycountSnapshots } from "@/lib/supabase/playcount_snapshots/selectPlaycountSnapshots";
import { insertPlaycountSnapshot } from "@/lib/supabase/playcount_snapshots/insertPlaycountSnapshot";
import { start } from "workflow/api";

vi.mock("@/lib/supabase/playcount_snapshots/selectPlaycountSnapshots", () => ({
  selectPlaycountSnapshots: vi.fn(),
}));
vi.mock("@/lib/supabase/playcount_snapshots/insertPlaycountSnapshot", () => ({
  insertPlaycountSnapshot: vi.fn(),
}));
vi.mock("workflow/api", () => ({ start: vi.fn() }));
vi.mock("@/app/workflows/playcountSnapshotWorkflow", () => ({
  playcountSnapshotWorkflow: vi.fn(),
}));

const monthly = (id: string, createdAt: string, albumIds: string[]) =>
  ({
    id,
    account: "acc_1",
    album_ids: albumIds,
    platforms: ["spotify"],
    schedule: "monthly",
    state: "done",
    album_count: albumIds.length,
    estimated_cost_usd: 0.003,
    created_at: createdAt,
  }) as never;

describe("startDueMonthlySnapshots", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("SNAPSHOT_MONTHLY_CAP_USD", "1");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-10T07:00:00Z"));
    vi.mocked(insertPlaycountSnapshot).mockResolvedValue({ id: "snap_new" } as never);
    vi.mocked(start).mockResolvedValue({ runId: "r" } as never);
  });

  it("re-runs the latest monthly snapshot per series when >30d old", async () => {
    vi.mocked(selectPlaycountSnapshots).mockResolvedValue([
      monthly("snap_2", "2026-06-09T07:00:00Z", ["a1"]),
      monthly("snap_1", "2026-05-09T07:00:00Z", ["a1"]),
    ]);

    const started = await startDueMonthlySnapshots();

    expect(selectPlaycountSnapshots).toHaveBeenNthCalledWith(1, {
      schedule: "monthly",
      requireComplete: true,
    });
    expect(insertPlaycountSnapshot).toHaveBeenCalledTimes(1);
    expect(insertPlaycountSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ account: "acc_1", album_ids: ["a1"], schedule: "monthly" }),
    );
    expect(started).toEqual({ started: 1, blocked: 0, deferred: 0 });
  });

  it("applies the monthly estimate cap using current spend and the frozen album list", async () => {
    vi.mocked(selectPlaycountSnapshots)
      .mockResolvedValueOnce([monthly("prior", "2026-06-10T07:00:00Z", ["a", "b"])])
      .mockResolvedValueOnce([
        { created_at: "2026-07-02T00:00:00Z", estimated_cost_usd: 0.995 },
      ] as never);

    expect(await startDueMonthlySnapshots()).toEqual({ started: 0, blocked: 1, deferred: 0 });
    expect(selectPlaycountSnapshots).toHaveBeenLastCalledWith({
      account: "acc_1",
      createdAfter: "2026-07-01T00:00:00.000Z",
      requireComplete: true,
    });
    expect(insertPlaycountSnapshot).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it.each([null, -0.01, Number.NaN])("rejects an unknown monthly cost (%s)", async cost => {
    vi.mocked(selectPlaycountSnapshots)
      .mockResolvedValueOnce([monthly("prior", "2026-06-10T07:00:00Z", ["a"])])
      .mockResolvedValueOnce([
        { created_at: "2026-07-02T00:00:00Z", estimated_cost_usd: cost },
      ] as never);

    await expect(startDueMonthlySnapshots()).rejects.toThrow(/estimate/i);
    expect(insertPlaycountSnapshot).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("starts at most the oldest eligible series and leaves later work due", async () => {
    vi.mocked(selectPlaycountSnapshots)
      .mockResolvedValueOnce([
        monthly("newer", "2026-06-01T07:00:00Z", ["a"]),
        monthly("older", "2026-05-01T07:00:00Z", ["b", "c"]),
      ])
      .mockResolvedValueOnce([]);
    expect(await startDueMonthlySnapshots()).toEqual({ started: 1, blocked: 0, deferred: 1 });
    expect(start).toHaveBeenCalledTimes(1);
    expect(insertPlaycountSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        album_ids: ["b", "c"],
        album_count: 2,
        estimated_cost_usd: 0.006,
      }),
    );
  });

  it.each(["0", "not-a-cap", "Infinity", "-1"])(
    "fails closed for an invalid or disabled cap (%s)",
    async cap => {
      vi.stubEnv("SNAPSHOT_MONTHLY_CAP_USD", cap);
      vi.mocked(selectPlaycountSnapshots)
        .mockResolvedValueOnce([monthly("prior", "2026-06-01T07:00:00Z", ["a"])])
        .mockResolvedValueOnce([]);
      expect(await startDueMonthlySnapshots()).toEqual({ started: 0, blocked: 1, deferred: 0 });
      expect(insertPlaycountSnapshot).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    },
  );

  it("does nothing when the latest run is fresh", async () => {
    vi.mocked(selectPlaycountSnapshots).mockResolvedValue([
      monthly("snap_2", "2026-06-25T07:00:00Z", ["a1"]),
    ]);

    expect(await startDueMonthlySnapshots()).toEqual({ started: 0, blocked: 0, deferred: 0 });
    expect(insertPlaycountSnapshot).not.toHaveBeenCalled();
  });
});
