import { expect, it } from "vitest";
import { convertToModelMessages, type UIMessage } from "ai";
import { convertMessagesStep } from "@/app/lib/workflows/convertMessagesStep";

const chat = (...parts: unknown[]) =>
  [
    { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
    { id: "a1", role: "assistant", parts },
    { id: "u2", role: "user", parts: [{ type: "text", text: "next" }] },
  ] as UIMessage[];
const part = (name: string, rest: object) => ({
  type: `tool-${name}`,
  toolCallId: `${name}-1`,
  input: { command: "ls" },
  ...rest,
});
const result = async (task: object) =>
  (await convertMessagesStep(chat(part("task", task))))[2].content[0] as unknown as {
    output: { value: string };
  };

it("sends a saved helper's summary back to the model, not its transcript", async () => {
  const final = [
    { role: "tool", content: [{ type: "tool-result", output: "SECRET".repeat(1_000) }] },
    { role: "assistant", content: [{ type: "text", text: "Fixed it." }] },
  ];
  const messages = chat(part("task", { state: "output-available", output: { final } }));
  const before = structuredClone(messages);
  const converted = await convertMessagesStep(messages);
  expect(JSON.stringify(converted)).not.toContain("SECRET");
  expect(converted[2].content[0]).toMatchObject({ output: { type: "text", value: "Fixed it." } });
  expect(messages).toEqual(before);
});

it("converts stopped, failed, open and malformed saved helper calls", async () => {
  const stopped = { state: "output-available", preliminary: true, output: { toolCallCount: 2 } };
  expect((await result(stopped)).output.value).toMatch(/stopped before it finished/);
  const failed = { state: "output-error", errorText: "Cancelled" };
  expect((await result(failed)).output).toEqual({ type: "error-text", value: "Cancelled" });
  for (const output of [null, "text", { final: "x" }, { final: [null] }])
    expect(await result({ state: "output-available", output })).toBeDefined();
  const open = chat(part("task", { state: "input-available" }));
  expect(await convertMessagesStep(open)).toEqual(await convertToModelMessages(open));
});

it("keeps every saved helper call when a turn is resumed, so the turn limit still counts them", async () => {
  const states = [
    { state: "output-available", output: { final: [] } },
    { state: "output-available", preliminary: true, output: {} },
    { state: "output-error", errorText: "x" },
    { state: "input-available" },
  ];
  const parts = states.map((state, i) => ({ ...part("task", state), toolCallId: `t${i}` }));
  const resumed = chat(...parts).slice(0, 2);
  const converted = await convertMessagesStep(resumed);
  const calls = converted.flatMap(m => (m.role === "assistant" ? (m.content as object[]) : []));
  expect(calls).toHaveLength(4);
  expect(calls).toEqual(calls.map(() => expect.objectContaining({ toolName: "task" })));
});

// `ask_user_question` also defines `toModelOutput`; passing it here would change old prompts.
it("converts every other tool exactly as before", async () => {
  const outputs = {
    bash: { success: true, stdout: "x", stderr: "" },
    read: { success: true, content: "1: x" },
    write: { success: true, bytesWritten: 3 },
    edit: { success: true, replacements: 1 },
    grep: { success: true, matches: [] },
    glob: { success: true, files: [] },
    todo_write: { success: true },
    web_fetch: { success: true, status: 200, body: "x", truncated: false },
    skill: { success: true, content: "x" },
    ask_user_question: { answers: { "Which?": "This" } },
    old_removed_tool: "plain text",
  };
  const messages = chat(
    ...Object.entries(outputs).map(([name, output]) =>
      part(name, { state: "output-available", output }),
    ),
  );
  expect(JSON.stringify(await convertMessagesStep(messages))).toBe(
    JSON.stringify(await convertToModelMessages(messages)),
  );
});
