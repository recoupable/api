import type { UIMessage } from "ai";
import { persistAssistantMessage } from "@/lib/chat/persistAssistantMessage";

/**
 * Persist the in-progress assistant message from the workflow body.
 *
 * Used for the replies no later iteration will save: the turn's last one, the
 * routing choice made before the loop, and catalog surfaces. In between, each
 * `runAgentStep` saves the previous iteration's reply before its model call,
 * so a long turn's transcript stays live without a durable step per save.
 *
 * `persistAssistantMessage` swallows its own errors, so this never throws.
 */
export async function persistAssistantMessageStep(
  chatId: string,
  message: UIMessage,
): Promise<void> {
  "use step";

  await persistAssistantMessage(chatId, message);
}
