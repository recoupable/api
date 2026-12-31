import { describe, it, expect, vi, beforeEach } from "vitest";
import { updateSongstatsBackfillQueue } from "../updateSongstatsBackfillQueue";
import supabase from "../../serverClient";

vi.mock("../../serverClient", () => {
  const mockFrom = vi.fn();
  const mockRpc = vi.fn();
  return { default: { from: mockFrom, rpc: mockRpc } };
});

describe("updateSongstatsBackfillQueue", () => {
  beforeEach(() => vi.clearAllMocks());

  it("updates a single row by id (one-element array)", async () => {
    const inFn = vi.fn().mockResolvedValue({ error: null });
    const update = vi.fn().mockReturnValue({ in: inFn });
    vi.mocked(supabase.from).mockReturnValue({ update } as never);

    await updateSongstatsBackfillQueue(["q1"], { status: "done" });

    expect(supabase.from).toHaveBeenCalledWith("songstats_backfill_queue");
    expect(update).toHaveBeenCalledWith({ status: "done" });
    expect(inFn).toHaveBeenCalledWith("id", ["q1"]);
  });

  it("bulk-updates many rows in one call (e.g. releasing a claimed batch)", async () => {
    const inFn = vi.fn().mockResolvedValue({ error: null });
    const update = vi.fn().mockReturnValue({ in: inFn });
    vi.mocked(supabase.from).mockReturnValue({ update } as never);

    await updateSongstatsBackfillQueue(["q1", "q2"], { status: "pending" });

    expect(update).toHaveBeenCalledWith({ status: "pending" });
    expect(inFn).toHaveBeenCalledWith("id", ["q1", "q2"]);
  });

  it("is a no-op on an empty id list (no DB call)", async () => {
    await updateSongstatsBackfillQueue([], { status: "pending" });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("throws on update error", async () => {
    const inFn = vi.fn().mockResolvedValue({ error: { message: "boom" } });
    const update = vi.fn().mockReturnValue({ in: inFn });
    vi.mocked(supabase.from).mockReturnValue({ update } as never);

    await expect(updateSongstatsBackfillQueue(["q1"], { status: "failed" })).rejects.toThrow(
      "Failed to update songstats backfill queue: boom",
    );
  });
});
