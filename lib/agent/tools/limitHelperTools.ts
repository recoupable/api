import type { ModelMessage, ToolSet } from "ai";
import { clipToolOutput } from "@/lib/agent/tools/clipToolOutput";
import { HELPER_LIMITS } from "@/lib/agent/tools/helperLimits";

/**
 * Bound one helper's tools: calls per step, size of each result and size of
 * all results together. Call once per helper; the counts live in this closure.
 *
 * Output, including the text of errors, never passes the total. Fixed notes come
 * on top: at most 30 characters per shortened result, and one short note for a
 * call that was not run or whose output was dropped.
 */
export function limitHelperTools<T extends ToolSet>(tools: T): T {
  // The AI SDK gives every tool call of one step the same `messages` array.
  let stepMessages: ModelMessage[] | undefined;
  let callsThisStep = 0;
  let charsLeft: number = HELPER_LIMITS.toolOutputCharsTotal;

  const limited = Object.entries(tools).map(([name, tool]) => [
    name,
    {
      ...tool,
      execute: async (input: never, options: { messages: ModelMessage[] }) => {
        if (options.messages !== stepMessages) {
          stepMessages = options.messages;
          callsThisStep = 0;
        }
        callsThisStep += 1;
        if (callsThisStep > HELPER_LIMITS.toolCallsPerStep)
          return {
            success: false,
            error: `Not run: at most ${HELPER_LIMITS.toolCallsPerStep} tool calls per step.`,
          };
        if (charsLeft <= 0)
          return {
            success: false,
            error: "Not run: the tool output limit is used up. Write your summary now.",
          };
        let output: unknown;
        try {
          output = await tool.execute?.(input, options as never);
        } catch (error) {
          output = {
            success: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
        // Calls of one step run in parallel. From here on nothing awaits, so each
        // one sees what the calls that finished before it have used.
        if (charsLeft <= 0)
          return {
            success: false,
            error: "Ran, but its output was dropped: the tool output limit is used up.",
          };
        const allowed = Math.min(HELPER_LIMITS.toolOutputChars, charsLeft);
        const clipped = clipToolOutput(output, allowed);
        charsLeft -= Math.min(JSON.stringify(clipped)?.length ?? 0, allowed);
        return clipped;
      },
    },
  ]);
  return Object.fromEntries(limited) as T;
}
