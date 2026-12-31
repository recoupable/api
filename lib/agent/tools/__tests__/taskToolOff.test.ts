import { expect, it, vi } from "vitest";
import { convertToModelMessages, readUIMessageStream, streamText, type UIMessage } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { buildAgentTools } from "@/lib/agent/buildAgentTools";
import { HELPERS_ENABLED } from "@/lib/agent/tools/helperLimits";
import { taskTool, type TaskToolOutput } from "@/lib/agent/tools/taskTool";

vi.mock("workflow", () => ({
  getStepMetadata: () => ({ attempt: 1, stepStartedAt: new Date() }),
}));

// Turning helpers on needs a review first, so it must change a test.
it("ships switched off: a call spends nothing and tells the model to do the work", async () => {
  expect(HELPERS_ENABLED).toBe(false);
  const yields: TaskToolOutput[] = [];
  // No model in the context: starting a helper would throw.
  const run = taskTool.execute!({ task: "t", instructions: "i" }, {
    messages: [],
    toolCallId: "t1",
  } as never) as AsyncIterable<TaskToolOutput>;
  for await (const output of run) yields.push(output);
  expect(yields).toHaveLength(1);
  expect(taskTool.toModelOutput!({ output: yields[0] } as never)).toMatchObject({
    value: expect.stringMatching(/not available. Do this work yourself/),
  });
});

it("gives a model that names the unoffered `task` a normal tool error, live and when saved", async () => {
  const parts = [
    { type: "stream-start", warnings: [] },
    {
      type: "tool-call",
      toolCallId: "t1",
      toolName: "task",
      input: '{"task":"t","instructions":"i"}',
    },
    {
      type: "finish",
      finishReason: { unified: "tool-calls" },
      usage: { inputTokens: {}, outputTokens: {} },
    },
  ];
  const parent = new MockLanguageModelV3({
    doStream: async () => ({
      stream: new ReadableStream({ start: c => (parts.forEach(p => c.enqueue(p)), c.close()) }),
    }),
  } as never);
  const result = streamText({ model: parent, prompt: "hi", tools: buildAgentTools() });
  let saved: UIMessage | undefined;
  for await (const m of readUIMessageStream({ stream: result.toUIMessageStream() })) saved = m;

  expect(parent.doStreamCalls[0].tools?.map(t => t.name)).not.toContain("task");
  expect(await result.finishReason).toBe("tool-calls");
  const reply = (await result.response).messages.at(-1);
  expect(JSON.stringify(reply)).toMatch(/unavailable tool 'task'. Available tools: bash/);
  expect(saved?.parts.at(-1)).toMatchObject({ type: "dynamic-tool", state: "output-error" });
  expect((await convertToModelMessages([saved!])).map(m => m.role)).toEqual(["assistant", "tool"]);
});
