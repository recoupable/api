import type { UIMessage } from "ai";

/**
 * True when a tool call in `message` still has no result once its iteration is
 * over, e.g. `ask_user_question` waiting for the user. The user's answer may
 * then change the saved message while the turn is still running.
 */
export function hasUnansweredToolCall(message: UIMessage): boolean {
  return message.parts.some(
    part =>
      (part.type === "dynamic-tool" || part.type.startsWith("tool-")) &&
      (part as { state?: string }).state === "input-available",
  );
}
