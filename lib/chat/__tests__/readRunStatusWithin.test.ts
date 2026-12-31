import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getWorkflowRunStatus } from "@/lib/chat/getWorkflowRunStatus";
import { readRunStatusWithin } from "@/lib/chat/readRunStatusWithin";

vi.mock("@/lib/chat/getWorkflowRunStatus", () => ({ getWorkflowRunStatus: vi.fn() }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("readRunStatusWithin", () => {
  it.each(["cancelled", "running"])("returns %s and leaves no timer behind", async status => {
    vi.mocked(getWorkflowRunStatus).mockResolvedValue(status as never);

    await expect(readRunStatusWithin("run-1", 100)).resolves.toBe(status);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns undefined when the read fails", async () => {
    vi.mocked(getWorkflowRunStatus).mockRejectedValue(new Error("read failed"));

    await expect(readRunStatusWithin("run-1", 100)).resolves.toBeUndefined();
  });

  it("returns undefined when the read is too slow, whatever it says later", async () => {
    vi.mocked(getWorkflowRunStatus).mockReturnValue(
      new Promise(resolve => setTimeout(() => resolve("cancelled"), 200)) as never,
    );

    const result = readRunStatusWithin("run-1", 100);
    await vi.advanceTimersByTimeAsync(100);

    await expect(result).resolves.toBeUndefined();
  });
});
