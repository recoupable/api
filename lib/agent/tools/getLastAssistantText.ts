/**
 * Text of the last assistant message in a helper transcript. Accepts any shape:
 * transcripts are also read back from saved chats. Blank text counts as none.
 */
export function getLastAssistantText(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  const content = messages.findLast(message => message?.role === "assistant")?.content;
  const texts = Array.isArray(content)
    ? content.filter(part => part?.type === "text").map(part => part.text)
    : [content];
  return texts.findLast(text => typeof text === "string" && text.trim());
}
