import { describe, it, expect, vi, beforeEach } from "vitest";
import { getWorkflowRunStatus } from "@/lib/chat/getWorkflowRunStatus";

const { runsGet } = vi.hoisted(() => ({ runsGet: vi.fn() }));

vi.mock("workflow/runtime", () => ({ getWorld: () => ({ runs: { get: runsGet } }) }));

describe("getWorkflowRunStatus", () => {
  beforeEach(() => {
    runsGet.mockReset();
  });

  it.each(["pending", "running", "completed", "failed", "cancelled"])(
    "returns %s without asking for the run's input or output",
    async status => {
      runsGet.mockResolvedValue({ status });

      await expect(getWorkflowRunStatus("wrun_1")).resolves.toBe(status);
      expect(runsGet).toHaveBeenCalledTimes(1);
      expect(runsGet).toHaveBeenCalledWith("wrun_1", { resolveData: "none" });
    },
  );

  it("passes a failed read on to the caller", async () => {
    const error = new Error("synthetic workflow API failure");
    runsGet.mockRejectedValue(error);

    await expect(getWorkflowRunStatus("wrun_1")).rejects.toBe(error);
  });
});
