import {
  SANDBOX_LIFECYCLE_ACTIVE_TURN_SLEEP_MS,
  SANDBOX_LIFECYCLE_MIN_SLEEP_MS,
} from "@/lib/sandbox/sandboxLifecycleConfig";

interface LifecycleSleepInput {
  nowMs: number;
  wakeAtMs: number;
  /** Null when the sandbox has no expiry; undefined when it is unknown. */
  expiryDueAtMs: number | null | undefined;
  /** True when the previous evaluation deferred to a running chat turn. */
  turnWasActive: boolean;
}

/**
 * Computes how long the lifecycle workflow sleeps before its next evaluation.
 *
 * The due time is set when a turn starts, so during a long turn it stays in
 * the past and only the floor applies. While a turn is running that floor is
 * longer, but the sleep never runs past the expiry due time, and the short
 * floor applies from then on: `/api/chat` refuses new messages on an expired
 * sandbox until this workflow has paused it.
 *
 * Pure, so it is safe to call from the workflow body on replay.
 *
 * @returns Epoch ms to sleep until.
 */
export function computeLifecycleSleepUntilMs({
  nowMs,
  wakeAtMs,
  expiryDueAtMs,
  turnWasActive,
}: LifecycleSleepInput): number {
  const defaultWakeMs = Math.max(wakeAtMs, nowMs + SANDBOX_LIFECYCLE_MIN_SLEEP_MS);
  if (!turnWasActive || wakeAtMs > nowMs || expiryDueAtMs === undefined) return defaultWakeMs;

  const activeTurnWakeMs = nowMs + SANDBOX_LIFECYCLE_ACTIVE_TURN_SLEEP_MS;
  if (expiryDueAtMs === null) return activeTurnWakeMs;

  return Math.min(activeTurnWakeMs, Math.max(expiryDueAtMs, defaultWakeMs));
}
