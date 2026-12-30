import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sleep } from "workflow";
import { clearLifecycleRunIdIfOwned } from "@/app/workflows/clearLifecycleRunIdIfOwned";
import { computeLifecycleWakeDecision } from "@/app/workflows/computeLifecycleWakeDecision";
import { runLifecycleEvaluation } from "@/app/workflows/runLifecycleEvaluation";
import { sandboxLifecycleWorkflow } from "@/app/workflows/sandboxLifecycleWorkflow";

vi.mock("workflow", () => ({ sleep: vi.fn() }));
vi.mock("@/app/workflows/clearLifecycleRunIdIfOwned", () => ({
  clearLifecycleRunIdIfOwned: vi.fn(),
}));
vi.mock("@/app/workflows/computeLifecycleWakeDecision", () => ({
  computeLifecycleWakeDecision: vi.fn(),
}));
vi.mock("@/app/workflows/runLifecycleEvaluation", () => ({ runLifecycleEvaluation: vi.fn() }));

const START = Date.parse("2026-01-01T00:00:00Z");
const TURN_MS = 25 * 60_000;

describe("sandboxLifecycleWorkflow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(START);
    vi.mocked(sleep).mockImplementation(async until => {
      vi.setSystemTime(Number(until));
    });
  });
  afterEach(() => vi.useRealTimers());

  it("checks a 25 minute turn about once a minute after the idle limit", async () => {
    vi.mocked(computeLifecycleWakeDecision).mockResolvedValue({
      shouldContinue: true,
      wakeAtMs: START + 5 * 60_000,
      expiryDueAtMs: START + 30 * 60_000,
    });
    vi.mocked(runLifecycleEvaluation).mockImplementation(async () =>
      Date.now() < START + TURN_MS
        ? { action: "skipped", reason: "active-workflow" }
        : { action: "hibernated" },
    );

    await sandboxLifecycleWorkflow("s", "sandbox-created", "run");

    expect(runLifecycleEvaluation).toHaveBeenCalledTimes(21);
    expect(computeLifecycleWakeDecision).toHaveBeenCalledWith("s", "run");
    expect(runLifecycleEvaluation).toHaveBeenCalledWith("s", "sandbox-created", "run");
    expect(Date.now()).toBeLessThanOrEqual(START + TURN_MS + 60_000);
    expect(clearLifecycleRunIdIfOwned).toHaveBeenCalledOnce();
  });

  it("returns to the 5 second floor after a not-due-yet result", async () => {
    vi.mocked(computeLifecycleWakeDecision).mockResolvedValue({
      shouldContinue: true,
      wakeAtMs: START,
      expiryDueAtMs: null,
    });
    vi.mocked(runLifecycleEvaluation)
      .mockResolvedValueOnce({ action: "skipped", reason: "active-workflow" })
      .mockResolvedValueOnce({ action: "skipped", reason: "not-due-yet" })
      .mockResolvedValueOnce({ action: "hibernated" });

    await sandboxLifecycleWorkflow("s", "sandbox-created", "run");

    expect(vi.mocked(sleep).mock.calls.map(([until]) => Number(until) - START)).toEqual([
      5_000, 65_000, 70_000,
    ]);
  });
});
