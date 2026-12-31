import { getLastAssistantText } from "@/lib/agent/tools/getLastAssistantText";

/**
 * What the parent model sees of a `task` call: only the helper's last words.
 *
 * Also runs on `task` results read back from saved chats, so it must accept any
 * shape without throwing. A result with no `final` is a progress update left
 * behind by a stopped helper, and must not be reported as finished. A helper
 * that said nothing at the end may have succeeded or not, so claim neither.
 */
export function taskToModelOutput({ output }: { output: unknown }): {
  type: "text";
  value: string;
} {
  const final = (output as { final?: unknown } | null | undefined)?.final;
  if (!Array.isArray(final))
    return {
      type: "text",
      value: "The subagent was stopped before it finished. Its work may be partly done.",
    };

  return {
    type: "text",
    value:
      getLastAssistantText(final) ??
      "The subagent ended without a summary. Check its work before relying on it.",
  };
}
