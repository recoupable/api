import { HELPER_LIMITS } from "@/lib/agent/tools/helperLimits";

/**
 * Why a helper was cut short, worded to follow "stopped early because".
 *
 * @param run.timedOut - The helper's own deadline fired.
 * @param run.failed - Its model request failed.
 * @param run.finishReason - Why its last model call ended.
 * @param run.steps - Model calls it finished.
 * @param run.toolCallCount - Tool calls it asked for.
 * @returns The reason, or `undefined` if the helper ended by itself.
 */
export function getHelperStopReason(run: {
  timedOut: boolean;
  failed: boolean;
  finishReason: string | undefined;
  steps: number;
  toolCallCount: number;
}): string | undefined {
  if (run.timedOut) return "it ran out of time";
  if (run.failed) return "its model request failed";
  if (run.finishReason === "length")
    return `it reached the ${HELPER_LIMITS.outputTokensPerCall} token limit for one reply`;
  // It still wanted to use tools, so one of the limits in `stopWhen` ended it.
  if (run.finishReason !== "tool-calls") return undefined;
  if (run.steps >= HELPER_LIMITS.steps)
    return `it reached its limit of ${HELPER_LIMITS.steps} steps`;
  if (run.toolCallCount >= HELPER_LIMITS.toolCallsAsked) return "it asked for too many tool calls";
  return "it reached its token limit";
}
