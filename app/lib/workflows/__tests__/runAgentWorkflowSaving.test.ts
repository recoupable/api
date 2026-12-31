import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { streamText, type UIMessage } from "ai";
import { runAgentWorkflow } from "@/app/lib/workflows/runAgentWorkflow";
import { runAgentStep } from "@/app/lib/workflows/runAgentStep";
import { persistAssistantMessage } from "@/lib/chat/persistAssistantMessage";
import { autoCommitChatTurn } from "@/lib/chat/auto-commit/autoCommitChatTurn";
import { handleChatCredits } from "@/lib/credits/handleChatCredits";

// The real loop and the real agent step together. Only their edges are faked.
const { statusRead, fullRunRead, runTool, real } = vi.hoisted(() => ({
  real: {} as { runAgentStep: typeof runAgentStep },
  statusRead: vi.fn(),
  fullRunRead: vi.fn(),
  runTool: vi.fn(),
}));

vi.mock("ai", async () => ({
  ...(await vi.importActual<typeof import("ai")>("ai")),
  streamText: vi.fn(),
}));
vi.mock("@ai-sdk/gateway", () => ({ gateway: (modelId: string) => ({ modelId }) }));
vi.mock("workflow", () => ({
  FatalError: class FatalError extends Error {},
  getWritable: () => new WritableStream(),
  getWorkflowMetadata: () => ({ workflowRunId: "wrun_1" }),
}));
vi.mock("workflow/runtime", () => ({ getWorld: () => ({ runs: { get: statusRead } }) }));
vi.mock("workflow/api", () => ({ getRun: fullRunRead }));
vi.mock("@/lib/chat/pollWorkflowCancellation", () => ({
  pollWorkflowCancellation: () => ({ stop: vi.fn(), done: Promise.resolve() }),
}));
vi.mock("@/app/lib/workflows/runAgentStep", async () => {
  const actual = await vi.importActual<typeof import("@/app/lib/workflows/runAgentStep")>(
    "@/app/lib/workflows/runAgentStep",
  );
  real.runAgentStep = actual.runAgentStep;
  return { runAgentStep: vi.fn(actual.runAgentStep) };
});
vi.mock("@/lib/chat/persistAssistantMessage", () => ({ persistAssistantMessage: vi.fn() }));
vi.mock("@/lib/credits/handleChatCredits", () => ({ handleChatCredits: vi.fn() }));
vi.mock("@/lib/chat/auto-commit/autoCommitChatTurn", () => ({ autoCommitChatTurn: vi.fn() }));
vi.mock("@/lib/chat/clearChatActiveStream", () => ({ clearChatActiveStream: vi.fn() }));
vi.mock("@/app/lib/workflows/convertMessagesStep", () => ({ convertMessagesStep: () => [] }));
vi.mock("@/app/lib/workflows/generateAssistantMessageId", () => ({
  generateAssistantMessageId: () => "asst",
}));
vi.mock("@/app/lib/workflows/prepareCatalogSurfaceStep", () => ({}));
vi.mock("@/app/lib/workflows/sendCatalogSurfaceStep", () => ({}));
vi.mock("@/app/lib/workflows/deleteEphemeralKeyStep", () => ({}));

const input = {
  messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] }],
  chatId: "chat-1",
  sessionId: "session-1",
  accountId: "acc-1",
  modelId: "anthropic/claude-haiku-4.5",
  agentContext: { sandbox: { state: { type: "vercel" }, workingDirectory: "/sandbox" } },
} as never;

const part = (n: number) => ({ type: "text" as const, text: `reply ${n}` });
/** Save number `n` (from 1) runs `effect` before it finishes. */
const duringSave = (n: number, effect: () => void) =>
  vi.mocked(persistAssistantMessage).mockImplementation(async () => {
    if (vi.mocked(persistAssistantMessage).mock.calls.length === n) effect();
  });
const passTime = (ms: number) => vi.setSystemTime(Date.now() + ms);
const counts = () => ({
  steps: vi.mocked(runAgentStep).mock.calls.length,
  modelCalls: vi.mocked(streamText).mock.calls.length,
  tools: runTool.mock.calls.length,
  saves: vi.mocked(persistAssistantMessage).mock.calls.map(([, message]) => message.parts.length),
  charges: vi.mocked(handleChatCredits).mock.calls.length,
  commits: vi.mocked(autoCommitChatTurn).mock.calls.length,
  statusReads: statusRead.mock.calls.length,
  fullRunReads: fullRunRead.mock.calls.length,
});
/** Three model calls, the first two with a tool. Saves list each saved reply's part count. */
const usual = {
  steps: 3,
  modelCalls: 3,
  tools: 2,
  saves: [1, 2, 3],
  charges: 1,
  commits: 1,
  statusReads: 2,
  fullRunReads: 0,
};
const stopped = {
  steps: 2,
  modelCalls: 1,
  tools: 1,
  saves: [1],
  charges: 0,
  commits: 0,
  statusReads: 1,
  fullRunReads: 0,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  statusRead.mockResolvedValue({ status: "running" });
  vi.mocked(persistAssistantMessage).mockResolvedValue(undefined);
  vi.mocked(streamText).mockImplementation((() => {
    const n = vi.mocked(streamText).mock.calls.length;
    return {
      toUIMessageStream: (options: {
        originalMessages: UIMessage[];
        onFinish: (event: { responseMessage: UIMessage }) => void;
      }) =>
        (async function* () {
          if (n < 3) runTool();
          const earlier = options.originalMessages[0];
          options.onFinish({
            responseMessage: { ...earlier, parts: [...earlier.parts, part(n)] },
          });
        })(),
      finishReason: Promise.resolve(n < 3 ? "tool-calls" : "stop"),
      response: Promise.resolve({ messages: [{ role: "assistant", content: `call ${n}` }] }),
    };
  }) as never);
});
afterEach(() => vi.useRealTimers());

describe("runAgentWorkflow: saving a reply inside the next step", () => {
  it("uses one status-only read per saved iteration and no full run read", async () => {
    await runAgentWorkflow(input);

    expect(counts()).toEqual(usual);
    expect(statusRead).toHaveBeenCalledWith("wrun_1", { resolveData: "none" });
  });

  it.each([
    ["fast", 0],
    ["slow", 700_000],
  ])("ends the turn when the user stops during a %s save", async (_, saveMs) => {
    duringSave(1, () => {
      passTime(saveMs);
      statusRead.mockResolvedValue({ status: "cancelled" });
    });

    await runAgentWorkflow(input);

    expect(counts()).toEqual(stopped);
    expect(vi.mocked(persistAssistantMessage).mock.calls[0]).toEqual([
      "chat-1",
      { id: "asst", role: "assistant", parts: [part(1)] },
    ]);
  });

  it("gives the model call one fresh step after a slow save, and saves nothing twice", async () => {
    await runAgentWorkflow(input);
    const usualPrompts = vi.mocked(streamText).mock.calls.map(([options]) => options.messages);
    vi.mocked(streamText).mockClear();
    [runAgentStep, persistAssistantMessage, handleChatCredits, autoCommitChatTurn].forEach(fn =>
      vi.mocked(fn as never as () => void).mockClear(),
    );
    [runTool, statusRead].forEach(fn => fn.mockClear());
    duringSave(1, () => passTime(700_000));

    await runAgentWorkflow(input);

    expect(counts()).toEqual({ ...usual, steps: 4 });
    expect(vi.mocked(streamText).mock.calls.map(([options]) => options.messages)).toEqual(
      usualPrompts,
    );
  });

  const hang = () => new Promise(() => {});
  const unknownStatus: [string, () => Promise<unknown>][] = [
    ["fails", () => Promise.reject(new Error("read failed"))],
    ["hangs", hang],
    ["comes back empty", () => Promise.resolve(undefined)],
  ];

  // Then only the runtime knows about the stop, and it acts between steps.
  it.each(unknownStatus)(
    "calls nothing more after a stop during the save when the status read %s",
    async (_, read) => {
      let runCancelled = false;
      vi.mocked(runAgentStep).mockImplementation(async stepInput => {
        if (runCancelled) throw new Error("the runtime starts no step in a cancelled run");
        return real.runAgentStep(stepInput);
      });
      statusRead.mockImplementation(read);
      duringSave(1, () => (runCancelled = true));

      const turn = runAgentWorkflow(input).catch(() => {});
      await vi.advanceTimersByTimeAsync(2_000);
      await turn;

      expect(counts()).toEqual({ ...stopped, steps: 3 });
    },
  );

  it.each(unknownStatus)(
    "goes on in one fresh step when the status read %s once",
    async (_, read) => {
      statusRead.mockImplementationOnce(read);

      const turn = runAgentWorkflow(input);
      await vi.advanceTimersByTimeAsync(2_000);
      await turn;

      expect(counts()).toEqual({ ...usual, steps: 4 });
      expect(vi.mocked(persistAssistantMessage).mock.lastCall?.[1].parts).toEqual(
        [1, 2, 3].map(part),
      );
      expect(vi.mocked(streamText).mock.lastCall?.[0].messages).toMatchObject([
        { content: "call 1" },
        { content: "call 2" },
      ]);
    },
  );

  it.each(unknownStatus)("finishes the turn when every status read %s", async (_, read) => {
    statusRead.mockImplementation(read);

    const turn = runAgentWorkflow(input);
    await vi.advanceTimersByTimeAsync(4_000);
    await turn;

    // One extra step for each of the two replies saved inside a step.
    expect(counts()).toEqual({ ...usual, steps: 5 });
  });
});
