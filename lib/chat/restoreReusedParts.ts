import type { UIMessage } from "ai";

/**
 * Rebuild the full assistant message from a step result produced by
 * `omitReusedParts` and the same `previous` message the step was given.
 * Pure, so it gives the same answer on every workflow replay.
 */
export function restoreReusedParts(
  result: { responseMessage: UIMessage | undefined; reusedPartCount?: number },
  previous: UIMessage,
): UIMessage | undefined {
  const { responseMessage, reusedPartCount = 0 } = result;
  if (!responseMessage || reusedPartCount === 0) return responseMessage;
  // Never save or continue from a reply with a silent gap in it.
  if (responseMessage.id !== previous.id || previous.parts.length < reusedPartCount)
    throw new Error("Assistant message history mismatch");
  return {
    ...responseMessage,
    parts: [...previous.parts.slice(0, reusedPartCount), ...responseMessage.parts],
  };
}
