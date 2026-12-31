import { beforeEach, describe, expect, it, vi } from "vitest";
import { waitForSnapshotMeasurements } from "@/lib/valuation/waitForSnapshotMeasurements";
import { selectSongMeasurements } from "@/lib/supabase/song_measurements/selectSongMeasurements";

vi.mock("@/lib/supabase/song_measurements/selectSongMeasurements", () => ({
  selectSongMeasurements: vi.fn(),
}));

const noSleep = () => Promise.resolve();

describe("waitForSnapshotMeasurements", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns true as soon as a measurement lands", async () => {
    vi.mocked(selectSongMeasurements)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([{ song: "US123" }] as never);
    const ok = await waitForSnapshotMeasurements("snap-1", { sleep: noSleep });
    expect(ok).toBe(true);
    expect(selectSongMeasurements).toHaveBeenCalledTimes(2);
    expect(selectSongMeasurements).toHaveBeenCalledWith({ snapshot: "snap-1", limit: 1 });
  });

  it("returns false only after polling through every attempt", async () => {
    vi.mocked(selectSongMeasurements).mockResolvedValue([] as never);
    const ok = await waitForSnapshotMeasurements("snap-1", { sleep: noSleep });
    expect(ok).toBe(false);
    // Guards against a regression that bails after the first empty response.
    expect(selectSongMeasurements).toHaveBeenCalledTimes(15);
  });

  /** Records each sleep and each check in order, so the poll schedule is assertable. */
  const recordSchedule = (rowsPerCheck: (check: number) => unknown[]) => {
    const schedule: (number | "check")[] = [];
    let checks = 0;
    vi.mocked(selectSongMeasurements).mockImplementation(async () => {
      schedule.push("check");
      return rowsPerCheck(++checks) as never;
    });
    const sleep = async (ms: number) => void schedule.push(ms);
    return { schedule, sleep };
  };

  it("checks a finished capture without waiting", async () => {
    const { schedule, sleep } = recordSchedule(() => [{ song: "US123" }]);
    expect(await waitForSnapshotMeasurements("snap-1", { captureDone: true, sleep })).toBe(true);
    expect(schedule).toEqual(["check"]);
  });

  it("still waits before the first check while a capture is in progress", async () => {
    const { schedule, sleep } = recordSchedule(() => [{ song: "US123" }]);
    expect(await waitForSnapshotMeasurements("snap-1", { sleep })).toBe(true);
    expect(schedule).toEqual([6000, "check"]);
  });

  it("falls back to polling when the immediate check comes back empty", async () => {
    // selectSongMeasurements reports a database error as [].
    const { schedule, sleep } = recordSchedule(check => (check === 1 ? [] : [{ song: "US123" }]));
    expect(await waitForSnapshotMeasurements("snap-1", { captureDone: true, sleep })).toBe(true);
    expect(schedule).toEqual(["check", 6000, "check"]);
  });

  it("keeps the 90s bound for a finished capture with no measurements", async () => {
    const { schedule, sleep } = recordSchedule(() => []);
    expect(await waitForSnapshotMeasurements("snap-1", { captureDone: true, sleep })).toBe(false);
    expect(schedule).toEqual(["check", ...Array(15).fill([6000, "check"]).flat()]);
  });
});
