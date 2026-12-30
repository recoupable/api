import { describe, expect, it } from "vitest";
import { computeLifecycleSleepUntilMs } from "@/lib/sandbox/computeLifecycleSleepUntilMs";

const NOW = 1_000_000_000;
const base = { nowMs: NOW, wakeAtMs: NOW - 1, expiryDueAtMs: null, turnWasActive: true };

describe("computeLifecycleSleepUntilMs", () => {
  it("keeps the 5 second floor when the last check did not find a running turn", () => {
    expect(computeLifecycleSleepUntilMs({ ...base, turnWasActive: false })).toBe(NOW + 5_000);
  });

  it("waits a minute between checks while a turn is running", () => {
    expect(computeLifecycleSleepUntilMs(base)).toBe(NOW + 60_000);
  });

  it.each([1, 5_000, 30_000, 300_000])(
    "keeps the normal wake time when the due time moved %i ms into the future",
    ahead => {
      const input = { ...base, wakeAtMs: NOW + ahead };
      expect(computeLifecycleSleepUntilMs(input)).toBe(
        computeLifecycleSleepUntilMs({ ...input, turnWasActive: false }),
      );
    },
  );

  it("wakes at the expiry due time when that is less than a minute away", () => {
    expect(computeLifecycleSleepUntilMs({ ...base, expiryDueAtMs: NOW + 20_000 })).toBe(
      NOW + 20_000,
    );
  });

  it.each([3_000, 0, -10_000, -3_600_000])(
    "checks every 5 seconds at and after the expiry due time (due in %i ms)",
    ahead => {
      expect(computeLifecycleSleepUntilMs({ ...base, expiryDueAtMs: NOW + ahead })).toBe(
        NOW + 5_000,
      );
    },
  );

  it("keeps the 5 second floor when the expiry is unknown", () => {
    expect(computeLifecycleSleepUntilMs({ ...base, expiryDueAtMs: undefined })).toBe(NOW + 5_000);
  });
});
