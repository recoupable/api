import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { streamText, type ModelMessage, type UIMessage } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { convertMessagesStep } from "@/app/lib/workflows/convertMessagesStep";
import { persistAssistantMessageStep } from "@/app/lib/workflows/persistAssistantMessageStep";
import { baseChatRow } from "@/lib/sessions/__tests__/baseChatRow";
import { getSessionChatHandler } from "@/lib/sessions/chats/getSessionChatHandler";
import { chatWorkflowBodySchema } from "@/lib/chat/validateChatWorkflow";

// Real save, load, request parsing and conversion. Fake: the database client
// (rows kept as JSON text), sign-in and the model.
const db = vi.hoisted(() => ({ rows: new Map<string, string>() }));
vi.mock("@/lib/supabase/serverClient", () => {
  const from = (table: string) => {
    let result: unknown[] = [];
    const query: Record<string, unknown> = {
      upsert: (row: { id: string }) => {
        db.rows.set(row.id, JSON.stringify(row));
        result = [row];
        return query;
      },
      then: (resolve: (value: unknown) => void) => resolve({ data: result, error: null }),
      maybeSingle: async () => ({ data: result[0] ?? null, error: null }),
      single: async () => ({ data: result[0] ?? {}, error: null }),
    };
    for (const name of ["update", "eq", "match", "order", "limit"]) query[name] = () => query;
    query.select = () => {
      if (table === "chat_messages") result = [...db.rows.values()].map(row => JSON.parse(row));
      return query;
    };
    return query;
  };
  return { default: { from } };
});
vi.mock("@/lib/auth/validateAuthContext", () => ({ validateAuthContext: vi.fn() }));
vi.mock("@/lib/sessions/chats/validateGetSessionChatRequest", () => ({
  validateGetSessionChatRequest: vi.fn(async () => ({
    chat: baseChatRow({ id: "c", session_id: "s" }),
    actorAccountId: "a",
  })),
}));

const user = (id: string) =>
  ({ id, role: "user", parts: [{ type: "text", text: "hi" }] }) as UIMessage;

/** Save a reply holding this `task` result, reload the chat, send a follow-up. */
async function modelSees(output: unknown) {
  const task = {
    type: "tool-task",
    toolCallId: "t1",
    state: "output-available",
    input: { task: "t", instructions: "i" },
    output,
  };
  await persistAssistantMessageStep("c", { id: "a1", role: "assistant", parts: [task] } as never);
  const loaded = await getSessionChatHandler(new NextRequest("https://example.com"), "s", "c");
  const history = (await loaded.json()).messages as UIMessage[];
  expect(history).toHaveLength(1);
  const body = { messages: [user("u1"), ...history, user("u2")], chatId: "c", sessionId: "s" };
  const { messages } = chatWorkflowBodySchema.parse(JSON.parse(JSON.stringify(body)));

  const model = new MockLanguageModelV3({
    doStream: async () => ({ stream: new ReadableStream({ start: c => c.close() }) }),
  } as never);
  const converted: ModelMessage[] = await convertMessagesStep(messages);
  await streamText({ model, messages: converted, onError: () => {} }).consumeStream();
  const sent = model.doStreamCalls[0].prompt.flatMap(m => (m.role === "tool" ? m.content : []));
  expect(sent).toHaveLength(1);
  return (sent[0] as { output: unknown }).output;
}

const NO_SUMMARY = "The subagent ended without a summary. Check its work before relying on it.";
const STOPPED = "The subagent was stopped before it finished. Its work may be partly done.";
const REFUSED = "Subagents are not available. Do this work yourself.";
const assistant = (content: unknown) => ({ role: "assistant", content });
const toolCall = { type: "tool-call", toolCallId: "b", toolName: "bash", input: {} };
const text = (value: unknown) => ({ type: "text", text: value });

beforeEach(() => db.rows.clear());

it.each([
  ["empty transcript", { final: [] }, NO_SUMMARY],
  ["null message", { final: [null] }, NO_SUMMARY],
  ["only tool calls last", { final: [assistant([toolCall])] }, NO_SUMMARY],
  [
    "tools ran, then nothing",
    { final: [assistant([toolCall]), { role: "tool", content: [] }, assistant([])] },
    NO_SUMMARY,
  ],
  ["empty text", { final: [assistant([text("")])] }, NO_SUMMARY],
  ["blank text", { final: [assistant([text(" \n\t")])] }, NO_SUMMARY],
  ["blank plain content", { final: [assistant("  ")] }, NO_SUMMARY],
  ["no content", { final: [{ role: "assistant" }] }, NO_SUMMARY],
  ["malformed content", { final: [assistant([null, 7, text(5), text(null)])] }, NO_SUMMARY],
  [
    "malformed transcript items",
    { final: ["x", 1, { role: "assistant", content: { a: 1 } }] },
    NO_SUMMARY,
  ],
  ["a summary", { final: [assistant([text("  Fixed 3 files.\n")])] }, "  Fixed 3 files.\n"],
  ["a plain-text summary", { final: [assistant("Fixed it.")] }, "Fixed it."],
  [
    "blank text after a summary",
    { final: [assistant([text("Fixed it."), text(" ")])] },
    "Fixed it.",
  ],
  ["a stopped helper", { toolCallCount: 2, startedAt: 1 }, STOPPED],
  ["a refused helper", { final: [assistant(REFUSED)], toolCallCount: 0 }, REFUSED],
])("sends the right text for a saved helper: %s", async (_, output, value) => {
  expect(await modelSees(output)).toEqual({ type: "text", value });
});
