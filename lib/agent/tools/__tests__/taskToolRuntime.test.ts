import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  APICallError,
  readUIMessageStream,
  streamText,
  type ModelMessage,
  type UIMessage,
} from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { convertMessagesStep } from "@/app/lib/workflows/convertMessagesStep";
import { wrapToolsWithAbort } from "@/lib/agent/contextManagement/wrapToolsWithAbort";
import { HELPER_LIMITS } from "@/lib/agent/tools/helperLimits";
import { taskTool, type TaskToolOutput } from "@/lib/agent/tools/taskTool";
import { connectVercel } from "@/lib/sandbox/vercel/connect/connectVercel";

// Real taskTool, wrapper and streamText. Only the model, the sandbox and the
// workflow metadata are fake. Limits are a mutable copy so tests can lower them.
vi.mock("@/lib/agent/tools/helperLimits", async importActual => {
  const actual = await importActual<typeof import("@/lib/agent/tools/helperLimits")>();
  return { HELPERS_ENABLED: true, HELPER_LIMITS: { ...actual.HELPER_LIMITS } };
});
const step = vi.hoisted(() => ({ attempt: 1, stepStartedAt: new Date() }));
vi.mock("workflow", () => ({ getStepMetadata: () => step }));
vi.mock("@/lib/sandbox/vercel/connect/connectVercel", () => ({ connectVercel: vi.fn() }));

const limits = HELPER_LIMITS as { -readonly [K in keyof typeof HELPER_LIMITS]: number };
const shipped = { ...HELPER_LIMITS };
const exec = vi.fn();
const NO_SUMMARY = /^The subagent ended without a summary\. Check its work before relying on it\.$/;
const never = new Promise<never>(() => {});

type Reply = Array<{ call: string; input?: unknown } | { text: string }>;
type Options = Parameters<MockLanguageModelV3["doStream"]>[0];
type Script = (n: number, options: Options) => Reply | Promise<Reply>;

function model(script: Script, tokens = 10, finish?: string) {
  let n = 0;
  return new MockLanguageModelV3({
    doStream: async options => {
      const reply = await script(n++, options);
      const calls = reply.some(part => "call" in part);
      const parts: unknown[] = [{ type: "stream-start", warnings: [] }];
      reply.forEach((part, i) => {
        const id = `${n}-${i}`;
        if ("call" in part)
          parts.push({
            type: "tool-call",
            toolCallId: id,
            toolName: part.call,
            input:
              typeof part.input === "string"
                ? part.input
                : JSON.stringify(part.input ?? { command: "ls" }),
          });
        else
          parts.push(
            { type: "text-start", id },
            { type: "text-delta", id, delta: part.text },
            { type: "text-end", id },
          );
      });
      parts.push({
        type: "finish",
        finishReason: { unified: finish ?? (calls ? "tool-calls" : "stop"), raw: "x" },
        usage: {
          inputTokens: { total: tokens, noCache: tokens, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
      });
      return {
        stream: new ReadableStream({ start: c => (parts.forEach(p => c.enqueue(p)), c.close()) }),
      };
    },
  } as never);
}

/** One parent model response that calls `task`, as `runAgentStep` runs it. */
async function run(
  helper: MockLanguageModelV3,
  opts: {
    helpers?: number;
    stop?: AbortSignal;
    messages?: ModelMessage[];
    instructions?: string;
    task?: string;
  } = {},
) {
  const task = {
    call: "task",
    input: { task: opts.task ?? "t", instructions: opts.instructions ?? "do it" },
  };
  const signal = opts.stop ?? new AbortController().signal;
  const result = streamText({
    model: model(() => Array.from({ length: opts.helpers ?? 1 }, () => task)),
    messages: opts.messages ?? [{ role: "user", content: "hi" }],
    tools: wrapToolsWithAbort({ task: taskTool }, signal),
    abortSignal: signal,
    experimental_context: {
      sandbox: { state: { sandboxName: "x" }, workingDirectory: "/w" },
      model: helper,
    },
  });
  let message: UIMessage | undefined;
  const progress: number[] = [];
  for await (const m of readUIMessageStream({ stream: result.toUIMessageStream() })) {
    message = m;
    progress.push(outputs(m)[0]?.toolCallCount ?? -1);
  }
  const seen = signal.aborted
    ? []
    : (await result.response).messages.filter(m => m.role === "tool");
  const parentSees = seen.flatMap(m => m.content as Array<{ output: { value: string } }>);
  return {
    message,
    progress,
    outputs: outputs(message),
    parentSees: parentSees.map(p => p.output.value),
  };
}
const outputs = (m?: UIMessage) =>
  (m?.parts ?? []).flatMap(p => ("output" in p && p.output ? [p.output as TaskToolOutput] : []));

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(limits, shipped);
  Object.assign(step, { attempt: 1, stepStartedAt: new Date() });
  exec.mockResolvedValue({ success: true, exitCode: 0, stdout: "ok", stderr: "" });
  vi.mocked(connectVercel).mockResolvedValue({ workingDirectory: "/w", exec } as never);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("task through the real AI SDK", () => {
  it("streams progress, keeps the transcript and gives the parent only the summary", async () => {
    const helper = model(n => (n < 2 ? [{ call: "bash" }] : [{ text: "All done." }]));
    const result = await run(helper);
    expect(exec).toHaveBeenCalledTimes(2);
    expect(result.progress).toEqual(expect.arrayContaining([0, 1, 2]));
    expect(result.outputs[0].final).toHaveLength(5);
    expect(result.outputs[0].usage).toMatchObject({ inputTokens: 30, outputTokens: 3 });
    expect(result.parentSees).toEqual(["All done."]);
  });

  it("cannot start a helper from a helper", async () => {
    const nested = { call: "task", input: { task: "t", instructions: "again" } };
    const helper = model(n => (n === 0 ? [nested] : [{ text: "No such tool." }]));
    const result = await run(helper);
    expect(helper.doStreamCalls).toHaveLength(2);
    expect(helper.doStreamCalls[0].tools?.map(t => t.name)).not.toContain("task");
    expect(result.parentSees).toEqual(["No such tool."]);
  });
});

describe("task limits: each gives the parent a normal result", () => {
  it("runs at most `atOnce` helpers from one response", async () => {
    const helper = model(() => [{ text: "ok" }]);
    const { parentSees } = await run(helper, { helpers: 5 });
    expect(helper.doStreamCalls).toHaveLength(2);
    expect(parentSees.filter(v => /only 2 subagents/.test(v))).toHaveLength(3);
  });

  it("runs at most `perTurn` helpers since the last user message", async () => {
    const earlier = (count: number): ModelMessage[] =>
      Array.from({ length: count }, (_, i) => [
        {
          role: "assistant" as const,
          content: [
            { type: "tool-call" as const, toolCallId: `e${i}`, toolName: "task", input: {} },
          ],
        },
        {
          role: "tool" as const,
          content: [
            {
              type: "tool-result" as const,
              toolCallId: `e${i}`,
              toolName: "task",
              output: { type: "text" as const, value: "x" },
            },
          ],
        },
      ]).flat();
    const user: ModelMessage = { role: "user", content: "hi" };
    const helper = model(() => [{ text: "ok" }]);
    const third = await run(helper, { helpers: 2, messages: [user, ...earlier(3)] });
    expect(helper.doStreamCalls).toHaveLength(1);
    expect(third.parentSees).toEqual(
      expect.arrayContaining(["ok", expect.stringMatching(/used its 4/)]),
    );
    await run(helper, { messages: [user, ...earlier(4), user] });
    expect(helper.doStreamCalls).toHaveLength(2);
  });

  it("never runs a helper again when the durable step is retried", async () => {
    step.attempt = 2;
    const helper = model(() => [{ text: "ok" }]);
    const { parentSees } = await run(helper);
    expect(helper.doStreamCalls).toHaveLength(0);
    expect(parentSees[0]).toMatch(/being retried/);
  });

  // Counted in UTF-16 units, so each emoji below is at least 2.
  it.each([
    ["plain text", "x"],
    ["emoji", "😀"],
    ["joined emoji", "👩‍👩‍👧‍👦"],
    ["rare characters", "𠮷"],
    ["half an emoji", "\ud83d"],
    ["accents", "é"],
  ])("limits task and instructions together: %s", async (_, unit) => {
    const max = shipped.requestChars;
    const over = unit.repeat(Math.floor(max / unit.length) + 1);
    const half = unit.repeat(Math.floor(max / 2 / unit.length) + 1);
    const helper = model(() => [{ text: "ok" }]);
    for (const input of [
      { task: over },
      { instructions: over },
      { task: half, instructions: half },
      { task: "x".repeat(max), instructions: "y" },
    ])
      expect((await run(helper, input)).parentSees[0]).toMatch(/limited to 50000/);
    expect(helper.doStreamCalls).toHaveLength(0);
    const fits = unit.repeat(Math.floor((max - 1) / unit.length));
    expect((await run(helper, { task: fits, instructions: "y" })).parentSees).toEqual(["ok"]);
  });

  it("does not start a helper late in the durable step", async () => {
    const helper = model(() => [{ text: "ok" }]);
    step.stepStartedAt = new Date(Date.now() - shipped.stepMs);
    const late = await run(helper);
    expect(helper.doStreamCalls).toHaveLength(0);
    expect(late.parentSees[0]).toMatch(/no time left/);
  });

  it("stops at the step limit and says so", async () => {
    const helper = model(() => [{ call: "bash" }, { text: "still going" }]);
    const { parentSees, outputs } = await run(helper);
    expect(helper.doStreamCalls).toHaveLength(30);
    expect(parentSees[0]).toMatch(/limit of 30 steps.*\n\n.*still going/s);
    expect(outputs[0].final?.at(-1)?.role).toBe("assistant");
  });

  it("runs at most `toolCallsPerStep` tools in every step", async () => {
    const helper = model(n =>
      n < 2 ? Array.from({ length: 20 }, () => ({ call: "bash" })) : [{ text: "ok" }],
    );
    await run(helper);
    expect(exec).toHaveBeenCalledTimes(16);
  });

  it("starts no model call after the token limit", async () => {
    const helper = model(() => [{ call: "bash" }], 200_000);
    const { parentSees } = await run(helper);
    expect(helper.doStreamCalls).toHaveLength(3);
    expect(parentSees[0]).toMatch(/token limit/);
  });

  it("starts no model call after too many tool calls were asked for", async () => {
    const helper = model(() => Array.from({ length: 200 }, () => ({ call: "bash" })));
    const { parentSees } = await run(helper);
    expect(helper.doStreamCalls).toHaveLength(3);
    expect(exec).toHaveBeenCalledTimes(24);
    expect(parentSees[0]).toMatch(/asked for too many tool calls/);
  });

  it("caps output tokens per call and reports a cut-off reply", async () => {
    const helper = model(() => [{ text: "half a sent" }], 10, "length");
    const { parentSees } = await run(helper);
    expect(helper.doStreamCalls[0].maxOutputTokens).toBe(16_000);
    expect(parentSees[0]).toMatch(/16000 token limit for one reply/);
  });

  it("bounds what tools can add to the helper's prompt", async () => {
    exec.mockResolvedValue({
      success: true,
      exitCode: 0,
      stdout: '"\n'.repeat(100_000),
      stderr: "",
    });
    const helper = model(n =>
      n < 3 ? Array.from({ length: 4 }, () => ({ call: "bash" })) : [{ text: "ok" }],
    );
    await run(helper);
    // 12 were asked for; the budget ran out first.
    expect(exec.mock.calls.length).toBeLessThan(12);
    const last = JSON.stringify(helper.doStreamCalls.at(-1)?.prompt);
    expect(last.length).toBeLessThan(shipped.toolOutputCharsTotal + 10_000);
  });

  it("bounds the size of one tool result", async () => {
    exec.mockResolvedValue({ success: true, exitCode: 0, stdout: "x".repeat(150_000), stderr: "" });
    const helper = model(n => (n === 0 ? [{ call: "bash" }] : [{ text: "ok" }]));
    await run(helper);
    const prompt = JSON.stringify(helper.doStreamCalls[1].prompt);
    expect(prompt.length).toBeGreaterThan(shipped.toolOutputChars - 1_000);
    expect(prompt.length).toBeLessThan(shipped.toolOutputChars + 10_000);
  });

  it("gives a helper only the time its durable step has left", async () => {
    step.stepStartedAt = new Date(Date.now() - shipped.stepMs + 80);
    const startedAt = Date.now();
    const { parentSees } = await run(model(() => never as never));
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(parentSees[0]).toMatch(/ran out of time/);
  });

  it("starts no tool that a slow model asks for after the time limit", async () => {
    limits.helperMs = 60;
    const call = (id: string) => ({
      type: "tool-call" as const,
      toolCallId: id,
      toolName: "bash",
      input: '{"command":"ls"}',
    });
    const helper = new MockLanguageModelV3({
      doStream: async () => ({
        stream: new ReadableStream({
          async start(c) {
            c.enqueue({ type: "stream-start", warnings: [] });
            c.enqueue(call("early"));
            await new Promise(resolve => setTimeout(resolve, 120));
            c.enqueue(call("late"));
          },
        }),
      }),
    });
    await run(helper);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it.each(["model", "tool"])(
    "stops a hung %s that ignores its signal, keeping work",
    async kind => {
      limits.helperMs = 60;
      if (kind === "tool")
        exec.mockResolvedValueOnce({ stdout: "first" }).mockReturnValueOnce(never);
      const helper = model(n => (kind === "model" && n === 1 ? never : [{ call: "bash" }]));
      const startedAt = Date.now();
      const { parentSees, outputs } = await run(helper);
      expect(Date.now() - startedAt).toBeLessThan(1_000);
      expect(parentSees[0]).toMatch(/ran out of time/);
      expect(outputs[0].final).toHaveLength(3);
      const calls = helper.doStreamCalls.length;
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(helper.doStreamCalls).toHaveLength(calls);
    },
  );
});

describe("task failures: each gives the parent a normal result", () => {
  it("keeps earlier work when a later model call fails", async () => {
    const helper = model(n => {
      if (n === 1) throw new Error("secret provider detail");
      return [{ call: "bash" }];
    });
    const { parentSees, outputs } = await run(helper);
    expect(parentSees[0]).toMatch(/model request failed, after asking for 1 tool calls/);
    expect(JSON.stringify(outputs)).not.toContain("secret");
    expect(outputs[0].final).toHaveLength(3);
  });

  it("tries a rate-limited call three times, then reports failure", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const helper = model(() => {
        throw new APICallError({
          message: "slow down",
          url: "x",
          requestBodyValues: {},
          statusCode: 429,
          isRetryable: true,
        });
      });
      const pending = run(helper);
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await pending).parentSees[0]).toMatch(/model request failed/);
      expect(helper.doStreamCalls).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets the helper continue after a tool error or malformed tool input", async () => {
    vi.mocked(connectVercel).mockRejectedValueOnce(new Error("no sandbox"));
    const helper = model(n =>
      n === 0
        ? [{ call: "bash" }]
        : n === 1
          ? [{ call: "bash", input: "{oops" }]
          : [{ text: "ok" }],
    );
    expect((await run(helper)).parentSees).toEqual(["ok"]);
  });

  it.each<[string, Script, RegExp]>([
    ["a summary", () => [{ text: " Done.\n" }], /^ Done\.\n$/],
    ["no reply", () => [], NO_SUMMARY],
    ["tools, then no reply", n => (n ? [] : [{ call: "bash" }]), NO_SUMMARY],
    ["tools, then blank text", n => (n ? [{ text: " \n" }] : [{ call: "bash" }]), NO_SUMMARY],
    ["a failed model", () => Promise.reject(new Error("down")), /model request failed/],
  ])("tells the parent the same live and from the saved chat: %s", async (_, script, expected) => {
    const { message, parentSees } = await run(model(script));
    expect(parentSees).toEqual([expect.stringMatching(expected)]);
    const saved = await convertMessagesStep([JSON.parse(JSON.stringify(message))]);
    const replayed = saved.flatMap(m => (m.role === "tool" ? m.content : []));
    expect(replayed).toMatchObject([{ output: { type: "text", value: parentSees[0] } }]);
  });
});

describe("task on Stop", () => {
  it("does not start when already stopped", async () => {
    const helper = model(() => [{ text: "ok" }]);
    await run(helper, { stop: AbortSignal.abort() });
    expect(helper.doStreamCalls).toHaveLength(0);
  });

  it.each(["model", "tool"])("ends promptly while a hung %s ignores its signal", async kind => {
    const stop = new AbortController();
    const hang = () => (setTimeout(() => stop.abort(), 20), never);
    if (kind === "tool") exec.mockImplementation(hang);
    const helper = model(n => (kind === "model" && n === 1 ? hang() : [{ call: "bash" }]));
    const startedAt = Date.now();
    const { outputs } = await run(helper, { stop: stop.signal });
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(outputs[0].final).toBeUndefined();
    const calls = [helper.doStreamCalls.length, exec.mock.calls.length];
    await new Promise(resolve => setTimeout(resolve, 100));
    expect([helper.doStreamCalls.length, exec.mock.calls.length]).toEqual(calls);
  });
});
