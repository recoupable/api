import { describe, it, expect, vi, beforeEach } from "vitest";
import { runAgentWorkflow } from "@/app/lib/workflows/runAgentWorkflow";
import { runAgentStep } from "@/app/lib/workflows/runAgentStep";
import { convertMessagesStep } from "@/app/lib/workflows/convertMessagesStep";
import { sendStreamStart } from "@/app/lib/workflows/sendStreamStart";
import { sendStreamFinish } from "@/app/lib/workflows/sendStreamFinish";
import { generateAssistantMessageId } from "@/app/lib/workflows/generateAssistantMessageId";
import { persistAssistantMessageStep } from "@/app/lib/workflows/persistAssistantMessageStep";
import { autoCommitChatTurn } from "@/lib/chat/auto-commit/autoCommitChatTurn";
import { CHAT_AGENT_MAX_ITERATIONS } from "@/lib/chat/const";

vi.mock("@/app/lib/workflows/prepareCatalogSurfaceStep", () => ({
  prepareCatalogSurfaceStep: vi.fn(),
}));
vi.mock("@/app/lib/workflows/sendCatalogSurfaceStep", () => ({ sendCatalogSurfaceStep: vi.fn() }));

vi.mock("@/app/lib/workflows/runAgentStep", () => ({ runAgentStep: vi.fn() }));
vi.mock("@/app/lib/workflows/convertMessagesStep", () => ({ convertMessagesStep: vi.fn() }));
vi.mock("@/app/lib/workflows/persistAssistantMessageStep", () => ({
  persistAssistantMessageStep: vi.fn(),
}));
vi.mock("@/app/lib/workflows/sendStreamStart", () => ({ sendStreamStart: vi.fn() }));
vi.mock("@/app/lib/workflows/sendStreamFinish", () => ({ sendStreamFinish: vi.fn() }));
vi.mock("@/app/lib/workflows/generateAssistantMessageId", () => ({
  generateAssistantMessageId: vi.fn(),
}));
vi.mock("@/app/lib/workflows/deleteEphemeralKeyStep", () => ({
  deleteEphemeralKeyStep: vi.fn(),
}));
vi.mock("@/app/lib/workflows/closeChatStream", () => ({ closeChatStream: vi.fn() }));
vi.mock("@/lib/chat/clearChatActiveStream", () => ({ clearChatActiveStream: vi.fn() }));
vi.mock("@/lib/credits/handleChatCredits", () => ({ handleChatCredits: vi.fn() }));
vi.mock("@/lib/chat/auto-commit/autoCommitChatTurn", () => ({ autoCommitChatTurn: vi.fn() }));

const writableStub = new WritableStream();
vi.mock("workflow", () => ({
  getWritable: vi.fn(() => writableStub),
  getWorkflowMetadata: vi.fn(() => ({
    workflowRunId: "wrun_loop_test",
    workflowName: "runAgentWorkflow",
    workflowStartedAt: new Date(0),
    url: "https://example.invalid/workflow",
  })),
}));

const baseInput = {
  messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] } as never],
  chatId: "chat-1",
  sessionId: "session-1",
  accountId: "acc-1",
  modelId: "anthropic/claude-haiku-4.5",
  agentContext: {
    sandbox: { state: { type: "vercel" }, workingDirectory: "/sandbox/mono" },
  } as never,
};

/** An assistant message carrying `n` parts, used to assert threading. */
const assistantMessage = (id: string) =>
  ({ id, role: "assistant", parts: [{ type: "text", text: id }] }) as never;

/** Queue a sequence of runAgentStep results, one per loop iteration. */
function queueSteps(results: Array<Record<string, unknown>>) {
  const mocked = vi.mocked(runAgentStep);
  results.forEach(r => mocked.mockResolvedValueOnce(r as never));
  // Anything beyond the queued results ends the loop, so a bug that
  // over-iterates fails on a count assertion rather than hanging.
  mocked.mockResolvedValue({
    finishReason: "stop",
    aborted: false,
    responseMessage: undefined,
    responseMessages: [],
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(generateAssistantMessageId).mockResolvedValue("asst-loop-id");
  vi.mocked(convertMessagesStep).mockResolvedValue([{ role: "user", content: "hi" }] as never);
});

describe("runAgentWorkflow — per-iteration agent loop", () => {
  it("keeps iterating while a step finishes on tool-calls, and stops once it finishes on stop", async () => {
    queueSteps([
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: assistantMessage("a1"),
        responseMessages: [{ role: "assistant", content: "call-1" }],
      },
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: assistantMessage("a2"),
        responseMessages: [{ role: "assistant", content: "call-2" }],
      },
      {
        finishReason: "stop",
        aborted: false,
        responseMessage: assistantMessage("a3"),
        responseMessages: [{ role: "assistant", content: "done" }],
      },
    ]);

    await runAgentWorkflow(baseInput);

    expect(runAgentStep).toHaveBeenCalledTimes(3);
  });

  it("threads each iteration's responseMessages into the next iteration's modelMessages", async () => {
    queueSteps([
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: assistantMessage("a1"),
        responseMessages: [{ role: "assistant", content: "call-1" }],
      },
      {
        finishReason: "stop",
        aborted: false,
        responseMessage: assistantMessage("a2"),
        responseMessages: [{ role: "assistant", content: "done" }],
      },
    ]);

    await runAgentWorkflow(baseInput);

    const secondCall = vi.mocked(runAgentStep).mock.calls[1][0] as {
      modelMessages: Array<{ role: string; content: string }>;
    };
    expect(secondCall.modelMessages).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "call-1" },
    ]);
  });

  it("emits exactly one stream start and one stream finish across a multi-iteration turn", async () => {
    queueSteps([
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: assistantMessage("a1"),
        responseMessages: [{ role: "assistant", content: "call-1" }],
      },
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: assistantMessage("a2"),
        responseMessages: [{ role: "assistant", content: "call-2" }],
      },
      {
        finishReason: "stop",
        aborted: false,
        responseMessage: assistantMessage("a3"),
        responseMessages: [],
      },
    ]);

    await runAgentWorkflow(baseInput);

    expect(sendStreamStart).toHaveBeenCalledTimes(1);
    expect(sendStreamStart).toHaveBeenCalledWith(writableStub, "asst-loop-id");
    expect(sendStreamFinish).toHaveBeenCalledTimes(1);
  });

  it("stops looping when a step reports the user aborted, even on tool-calls", async () => {
    queueSteps([
      {
        finishReason: "tool-calls",
        aborted: true,
        responseMessage: assistantMessage("a1"),
        responseMessages: [{ role: "assistant", content: "call-1" }],
      },
    ]);

    await runAgentWorkflow(baseInput);

    expect(runAgentStep).toHaveBeenCalledTimes(1);
  });

  // Each reply is saved at the start of the next iteration's step, before its
  // model call, so there is no separate save step (and replay) per iteration.
  // Only the last reply, which has no next iteration, needs its own step.
  it("hands each reply to the next iteration to save, and saves the last one itself", async () => {
    queueSteps([
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: assistantMessage("a1"),
        responseMessages: [{ role: "assistant", content: "call-1" }],
      },
      {
        finishReason: "stop",
        aborted: false,
        responseMessage: assistantMessage("a2"),
        responseMessages: [],
      },
    ]);

    await runAgentWorkflow(baseInput);

    const calls = vi.mocked(runAgentStep).mock.calls.map(([input]) => input);
    expect(calls[0].saveToChatId).toBeUndefined();
    expect(calls[1].saveToChatId).toBe("chat-1");
    expect(calls[1].originalMessages).toEqual([assistantMessage("a1")]);
    expect(persistAssistantMessageStep).toHaveBeenCalledTimes(1);
    expect(persistAssistantMessageStep).toHaveBeenCalledWith("chat-1", assistantMessage("a2"));
    expect(vi.mocked(persistAssistantMessageStep).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(sendStreamFinish).mock.invocationCallOrder[0],
    );
  });

  // A retried step would save the reply again, over the user's answer.
  it("saves a reply that waits for the user once, in its own step", async () => {
    const question = {
      id: "asst-loop-id",
      role: "assistant",
      parts: [{ type: "tool-ask_user_question", toolCallId: "q", state: "input-available" }],
    };
    queueSteps([
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: question,
        responseMessages: [],
      },
    ]);

    await runAgentWorkflow(baseInput);

    expect(persistAssistantMessageStep).toHaveBeenCalledExactlyOnceWith("chat-1", question);
    expect(vi.mocked(runAgentStep).mock.calls[1][0].saveToChatId).toBeUndefined();
    expect(vi.mocked(persistAssistantMessageStep).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(runAgentStep).mock.invocationCallOrder[1],
    );
  });

  it("does not save again when an iteration produced no message", async () => {
    queueSteps([
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: assistantMessage("a1"),
        responseMessages: [],
      },
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: undefined,
        responseMessages: [],
      },
    ]);

    await runAgentWorkflow(baseInput);

    expect(vi.mocked(runAgentStep).mock.calls.map(([input]) => input.saveToChatId)).toEqual([
      undefined,
      "chat-1",
      undefined,
    ]);
    expect(persistAssistantMessageStep).not.toHaveBeenCalled();
  });

  it("repeats an iteration that only saved, with the same input and no second save", async () => {
    const reply = {
      finishReason: "tool-calls",
      aborted: false,
      responseMessage: assistantMessage("a1"),
      responseMessages: [{ role: "assistant", content: "call-1" }],
    };
    const savedOnly = { ...reply, savedOnly: true, responseMessage: undefined };
    queueSteps([reply, { ...savedOnly, responseMessages: [] }]);
    vi.mocked(runAgentStep).mockResolvedValue(reply as never);

    await runAgentWorkflow(baseInput);

    const [, saved, repeated] = vi.mocked(runAgentStep).mock.calls.map(([input]) => input);
    expect(saved.saveToChatId).toBe("chat-1");
    expect(repeated).toEqual({ ...saved, saveToChatId: undefined });
    // Saving is not a model call, so it does not use up one of the turn's iterations.
    expect(runAgentStep).toHaveBeenCalledTimes(CHAT_AGENT_MAX_ITERATIONS + 1);
  });

  it("rebuilds the full reply from the parts each iteration added", async () => {
    const part = (text: string) => ({ type: "text", text });
    const reply = (...parts: unknown[]) => ({ id: "asst-loop-id", role: "assistant", parts });
    queueSteps([
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: reply(part("one")),
        responseMessages: [],
      },
      {
        finishReason: "tool-calls",
        aborted: false,
        responseMessage: reply(part("two")),
        reusedPartCount: 1,
        responseMessages: [],
      },
      {
        finishReason: "stop",
        aborted: false,
        responseMessage: reply(part("three")),
        reusedPartCount: 2,
        responseMessages: [],
      },
    ]);

    await runAgentWorkflow(baseInput);

    expect(vi.mocked(runAgentStep).mock.calls[2][0].originalMessages).toEqual([
      reply(part("one"), part("two")),
    ]);
    const full = reply(part("one"), part("two"), part("three"));
    expect(persistAssistantMessageStep).toHaveBeenCalledWith("chat-1", full);
    expect(vi.mocked(autoCommitChatTurn).mock.calls[0][0].responseMessage).toEqual(full);
  });

  it("bounds a runaway tool-call loop at CHAT_AGENT_MAX_ITERATIONS", async () => {
    vi.mocked(runAgentStep).mockResolvedValue({
      finishReason: "tool-calls",
      aborted: false,
      responseMessage: assistantMessage("a"),
      responseMessages: [{ role: "assistant", content: "again" }],
    } as never);

    await runAgentWorkflow(baseInput);

    expect(runAgentStep).toHaveBeenCalledTimes(CHAT_AGENT_MAX_ITERATIONS);
    expect(persistAssistantMessageStep).toHaveBeenCalledTimes(1);
  });
});
