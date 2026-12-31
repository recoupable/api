import type { ModelMessage } from "ai";
import { HELPER_LIMITS, HELPERS_ENABLED } from "@/lib/agent/tools/helperLimits";

/**
 * Helpers started per parent model response. The AI SDK hands every tool call
 * of one response the same `messages` array, so the array identifies it.
 */
const startedFrom = new WeakMap<ModelMessage[], number>();

/**
 * Check whether a `task` helper may start and, if so, count it as started.
 *
 * @param opts.messages - The parent prompt this `task` call answers.
 * @param opts.task - Short description the parent gave the helper.
 * @param opts.instructions - What the parent asked the helper to do.
 * @param opts.attempt - Which attempt of the durable step this is, from 1.
 * @param opts.remainingMs - Time left for helpers in this durable step.
 * @returns Why the helper may not start, written for the parent model, or `undefined` to start.
 */
export function checkAndReserveHelper(opts: {
  messages: ModelMessage[];
  task: string;
  instructions: string;
  attempt: number;
  remainingMs: number;
}): string | undefined {
  const { messages } = opts;
  if (!HELPERS_ENABLED) return "Subagents are not available. Do this work yourself.";
  // The failed attempt may have run a helper that already changed files or ran
  // commands. Never run it again.
  if (opts.attempt > 1)
    return "Not started: this step is being retried and an earlier try may already have run a subagent. Check the current state of the files, then do the remaining work yourself.";
  if (opts.remainingMs <= 0)
    return "Not started: this step has no time left for a subagent. Do this work yourself.";
  if (opts.task.length + opts.instructions.length > HELPER_LIMITS.requestChars)
    return `Not started: task and instructions are limited to ${HELPER_LIMITS.requestChars} characters together. Save long material to a file and give its path.`;

  const started = startedFrom.get(messages) ?? 0;
  if (started >= HELPER_LIMITS.atOnce)
    return `Not started: only ${HELPER_LIMITS.atOnce} subagents can run at once.`;

  const turn = messages.slice(messages.findLastIndex(m => m.role === "user") + 1);
  const requested = turn
    .flatMap(m => (m.role === "assistant" && typeof m.content !== "string" ? m.content : []))
    .filter(part => part.type === "tool-call" && part.toolName === "task").length;
  if (requested + started >= HELPER_LIMITS.perTurn)
    return `Not started: this turn has used its ${HELPER_LIMITS.perTurn} subagent calls. Do this work yourself.`;

  startedFrom.set(messages, started + 1);
  return undefined;
}
