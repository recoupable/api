import type { ModelMessage, ToolSet } from "ai";
import { clipToolOutput } from "@/lib/agent/tools/clipToolOutput";
import { HELPER_LIMITS } from "@/lib/agent/tools/helperLimits";

/**
 * Bound one helper's tools: calls per step, size of each result and size of
 * all results together. Call once per helper; the counts live in this closure.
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
        const output = clipToolOutput(
          await tool.execute?.(input, options as never),
          Math.min(HELPER_LIMITS.toolOutputChars, Math.max(0, charsLeft)),
        );
        charsLeft -= JSON.stringify(output)?.length ?? 0;
        return output;
      },
    },
  ]);
  return Object.fromEntries(limited) as T;
}
