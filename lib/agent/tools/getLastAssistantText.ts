/**
 * Text of the last assistant message in a helper transcript. Accepts any shape:
 * transcripts are also read back from saved chats.
 */
export function getLastAssistantText(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  const content = messages.findLast(message => message?.role === "assistant")?.content;
  const text = Array.isArray(content)
    ? content.findLast(part => part?.type === "text")?.text
    : content;
  return typeof text === "string" && text ? text : undefined;
}
