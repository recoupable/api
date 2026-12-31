import { isDeepStrictEqual } from "node:util";
import type { UIMessage } from "ai";

/**
 * Drop the leading parts of `message` that are identical to `previous`, the
 * message it continues. The caller already holds `previous`, so returning those
 * parts from a durable step would store another copy of the whole reply on
 * every iteration. `restoreReusedParts` puts them back.
 *
 * Compares parts rather than counting them: a tool result or a user stop can
 * change an earlier part, and everything from the first change on is kept.
 */
export function omitReusedParts(
  message: UIMessage | undefined,
  previous: UIMessage | undefined,
): { responseMessage: UIMessage | undefined; reusedPartCount?: number } {
  if (!message || message.id !== previous?.id || message.role !== previous.role)
    return { responseMessage: message };

  let reusedPartCount = 0;
  while (
    reusedPartCount < Math.min(message.parts.length, previous.parts.length) &&
    isDeepStrictEqual(message.parts[reusedPartCount], previous.parts[reusedPartCount])
  )
    reusedPartCount++;

  if (reusedPartCount === 0) return { responseMessage: message };
  return {
    responseMessage: { ...message, parts: message.parts.slice(reusedPartCount) },
    reusedPartCount,
  };
}
