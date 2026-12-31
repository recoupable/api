import { assertNoRetainedFieldModelInput } from "@/lib/chat/retained-field/assertNoRetainedFieldModelInput";
import { streamText, type ModelMessage, type UIMessage, type UIMessageChunk } from "ai";
import { gateway } from "@ai-sdk/gateway";
import { agentCustomInstructions } from "@/lib/chat/agentCustomInstructions";
import { buildAgentSystemPrompt } from "@/lib/chat/buildAgentSystemPrompt";
import { buildAgentTools } from "@/lib/agent/buildAgentTools";
import type { AgentContext, DurableAgentContext } from "@/lib/agent/tools/AgentContext";
import { buildMessageMetadataCallback } from "@/lib/agent/messageMetadata/buildMessageMetadataCallback";
import type { AgentMessageMetadata } from "@/lib/agent/messageMetadata/AgentMessageMetadata";
import { addCacheControlToTools } from "@/lib/agent/contextManagement/addCacheControlToTools";
import { addCacheControlToMessages } from "@/lib/agent/contextManagement/addCacheControlToMessages";
import { wrapToolsWithAbort } from "@/lib/agent/contextManagement/wrapToolsWithAbort";
import { pollWorkflowCancellation } from "@/lib/chat/pollWorkflowCancellation";
import { closeOpenToolCalls } from "@/lib/chat/closeOpenToolCalls";
import { omitReusedParts } from "@/lib/chat/omitReusedParts";
import { persistAssistantMessage } from "@/lib/chat/persistAssistantMessage";
import { isAbortError } from "@/lib/chat/isAbortError";
import { isRunCancelled } from "@/lib/chat/isRunCancelled";
import { readRunStatusWithin } from "@/lib/chat/readRunStatusWithin";
import { getWorkflowMetadata } from "workflow";

export type RunAgentStepInput = {
  /**
   * Conversation so far, in model form. Owned by `runAgentWorkflow`, which
   * appends each iteration's `responseMessages` before the next call — that
   * is how iteration N+1 sees iteration N's tool results.
   */
  modelMessages: ModelMessage[];
  /**
   * The UI-form messages this iteration appends to. When the last entry is
   * the in-progress assistant message, the AI SDK keeps building THAT
   * message rather than starting a new one, so `responseMessage` comes back
   * cumulative and each persist overwrites one row.
   */
  originalMessages: UIMessage[];
  modelId: string;
  reasoningEffort?: "low" | "medium" | "high";
  writable: WritableStream<UIMessageChunk>;
  /**
   * The JSON-serializable agent context that survives the durable
   * workflow input. `runAgentStep` widens it into a full `AgentContext`
   * by attaching `model` (and optionally `subagentModel`) before
   * threading into `streamText`'s `experimental_context`. Mirrors
   * open-agents' prepareCall pattern, where the constructed callModel
   * is added to `experimental_context` right before each model call.
   */
  agentContext: DurableAgentContext;
  /** Active artist for the run — surfaced in the agent's system prompt (chat#1837). */
  artistId?: string;
  /** Owning account id — surfaced alongside the artist in the system prompt. */
  accountId?: string;
  /**
   * Whether a user is present to answer `ask_user_question`. Interactive chat
   * sets true (default); headless runs (`/api/chat/runs`, `customer-prompt-task`)
   * set false so the tool is withheld — no one is there to reply.
   */
  interactive?: boolean;
  /**
   * Stable id to assign to the assistant message produced by this
   * step. Generated once in `runAgentWorkflow` so:
   *
   *   - Every chunk in this step's `toUIMessageStream` carries the
   *     same id (the AI SDK threads it through).
   *   - Future multi-step iterations of the agent loop reuse the
   *     same id so a single conversational reply is one row in
   *     `chat_messages` rather than fragmenting per tool-call cycle.
   *   - Resume after tool-call interaction reattaches to the in-
   *     progress assistant message rather than spawning a new one.
   *
   * Mirrors open-agents' `runAgentStep(messages, originalMessages,
   * messageId, ...)` signature in
   * `apps/web/app/workflows/chat.ts`.
   */
  assistantMessageId: string;
  /**
   * Set when the previous iteration's reply (the last of `originalMessages`)
   * still has to be saved to this chat. Saving it here instead of in a step of
   * its own halves the turn's durable steps and full event-log replays.
   */
  saveToChatId?: string;
};

export type RunAgentStepResult = {
  finishReason: string;
  /**
   * The assistant message captured from the stream's `onFinish`, without the
   * leading parts it shares with the last of `originalMessages`. `undefined`
   * if the stream finished without emitting one. Returned rather than
   * persisted here — `runAgentWorkflow` rebuilds the cumulative message with
   * `restoreReusedParts`, has it saved and charges credits from its metadata.
   */
  responseMessage: UIMessage | undefined;
  /** How many leading parts were left out of `responseMessage`; absent when none. */
  reusedPartCount?: number;
  /**
   * Model-form messages this iteration produced (assistant turn + any tool
   * results). `runAgentWorkflow` appends these to `modelMessages` so the
   * next iteration continues the conversation instead of repeating it.
   */
  responseMessages: ModelMessage[];
  /** True when the user stopped the run; `runAgentWorkflow` skips billing + auto-commit on abort. */
  aborted: boolean;
  /**
   * Set when the previous reply was saved but the model was not called: the save
   * was slow, or it is unknown whether the user stopped the run meanwhile.
   * `runAgentWorkflow` repeats the iteration in a fresh step, without the save.
   */
  savedOnly?: boolean;
};

/** Saving for longer than this leaves the model call to a fresh step. */
const SLOW_SAVE_MS = 10_000;
/** Longest wait for the stop check that follows the save. */
const STOP_CHECK_TIMEOUT_MS = 2_000;

/**
 * ONE LLM call (plus that call's tool executions) in the chat workflow.
 * Runs as a Vercel Workflow `"use step"` so:
 *
 *   - Sandbox-banned APIs (`fetch`, `setTimeout`, `crypto`) are legal inside.
 *   - The result is journaled — a replay resumes from the last completed
 *     iteration rather than re-billing the model and re-running tools.
 *
 * Deliberately does NOT set `stopWhen`: the AI SDK default is
 * `isStepCount(1)`, so this returns after a single model call and the
 * tool-call → tool-result → next-call loop is driven by `runAgentWorkflow`'s
 * body instead. That is the whole point of the decomposition — a step that
 * wrapped the full loop ran 11-25 minutes, blew Vercel's 800 s function
 * ceiling, and was retried 4 times, mailing the customer once per attempt
 * (chat#1918).
 *
 * @param input - Model messages + selected model + writable stream + agent context.
 * @returns finishReason, the cumulative assistant message, and this
 *          iteration's response messages for threading into the next.
 */
export async function runAgentStep(input: RunAgentStepInput): Promise<RunAgentStepResult> {
  "use step";

  assertNoRetainedFieldModelInput([input.modelMessages, input.originalMessages]);

  console.log("[runAgentStep] start", {
    modelId: input.modelId,
    messageCount: input.modelMessages.length,
    hasSandboxState: Boolean(input.agentContext.sandbox?.state),
  });

  // Save BEFORE the model call, never after it: a crash during the save then
  // has no tool side effect behind it for the retry to repeat (chat#1918), and
  // a repeated save writes the same row again. Never throws.
  const { workflowRunId } = getWorkflowMetadata();
  const previousMessage = input.originalMessages.at(-1);
  if (input.saveToChatId && previousMessage) {
    const saveStartedAt = Date.now();
    await persistAssistantMessage(input.saveToChatId, previousMessage);
    const nothingNew = { responseMessage: undefined, responseMessages: [] };
    const status = await readRunStatusWithin(workflowRunId, STOP_CHECK_TIMEOUT_MS);
    // The user stopped the run during the save: call neither model nor tools.
    if (status === "cancelled") return { ...nothingNew, finishReason: "stop", aborted: true };
    // Leave the call to a fresh step if the status is unknown, because the runtime
    // starts no step in a cancelled run. Also after a slow save, so the tools get a
    // full time limit: a step killed after they ran would run them again.
    if (status !== "running" || Date.now() - saveStartedAt > SLOW_SAVE_MS)
      return { ...nothingNew, finishReason: "tool-calls", aborted: false, savedOnly: true };
  }

  // Source an abort signal for streamText by polling our own run.status.
  const cancelController = new AbortController();
  const poller = pollWorkflowCancellation(workflowRunId, cancelController);

  // Mark the last tool with `cacheControl: { type: "ephemeral" }` so
  // Anthropic caches the tool-definitions block across the conversation.
  // wrapToolsWithAbort backstops tools that ignore their own abortSignal —
  // without it, a hung tool keeps streamText awaiting forever on stop.
  const tools = wrapToolsWithAbort(
    addCacheControlToTools({
      tools: buildAgentTools({ skills: input.agentContext.skills, interactive: input.interactive }),
      model: input.modelId,
    }),
    cancelController.signal,
  );
  // Construct the model here (not in the workflow input) — LanguageModel
  // instances aren't JSON-serializable and can't ride durable inputs.
  // Then attach to AgentContext so tools see the same model the parent
  // is using, matching open-agents' `prepareCall` pattern.
  const callModel = gateway(input.modelId);
  const agentContext: AgentContext = {
    ...input.agentContext,
    model: callModel,
  };
  // Build the system prompt with the sandbox's real cwd baked in
  // (rather than a static `agentCustomInstructions` string). Without
  // this the agent has to `pwd` on every turn because its prompt
  // doesn't tell it where it is. Mirrors open-agents'
  // `buildSystemPrompt`.
  const systemPrompt = buildAgentSystemPrompt({
    cwd: input.agentContext.sandbox.workingDirectory,
    customInstructions: agentCustomInstructions,
    artistId: input.artistId,
    accountId: input.accountId,
  });
  // No `stopWhen` — the AI SDK default `isStepCount(1)` bounds this call to
  // ONE model call so the step stays seconds long. The loop lives in
  // `runAgentWorkflow`. Mark the LAST message with cacheControl so Anthropic
  // incrementally caches the conversation prefix; with one call per step
  // this replaces the old `prepareStep` hook.
  const result = streamText({
    model: callModel,
    // Set explicitly on every Astra call, including follow-up tool iterations.
    ...(input.modelId === "openai/gpt-6-astra"
      ? { providerOptions: { openai: { reasoningEffort: input.reasoningEffort ?? "medium" } } }
      : {}),
    system: systemPrompt,
    messages: addCacheControlToMessages({ messages: input.modelMessages, model: input.modelId }),
    tools,
    abortSignal: cancelController.signal,
    experimental_context: agentContext,
  });

  // `messageMetadata` emits {modelId, usage, cost} chunks the UI renders as
  // model/cost badges. Seeded from the in-progress assistant message so the
  // running totals span the whole turn rather than resetting each iteration.
  const previousMetadata =
    previousMessage?.role === "assistant"
      ? (previousMessage.metadata as AgentMessageMetadata | undefined)
      : undefined;
  const messageMetadata = buildMessageMetadataCallback({
    modelId: input.modelId,
    seed: previousMetadata,
  });

  // Drive the stream directly and write each part to the shared writable,
  // mirroring upstream open-agents. There is deliberately no
  // `createUIMessageStream` wrapper: its only draw was `onStepFinish` for
  // in-step persistence, and with one model call per step that fires once
  // anyway. The wrapper also has to be put in "persistence mode" separately
  // from the inner stream, and missing that silently dropped every tool call
  // from the transcript (chat#1918). This call's reply is saved by the next
  // iteration, or by the workflow body after the last one.
  // SDK onFinish may run while iterator cancellation unwinds. Keep a privacy
  // refusal authoritative even if cancellation replaces the thrown error.
  let outputRefusal: unknown;
  const assertOutput = (output: unknown) => {
    try {
      assertNoRetainedFieldModelInput(output);
    } catch (error) {
      outputRefusal = error;
      throw error;
    }
  };
  let responseMessage: UIMessage | undefined;
  let finishReason: string;
  let responseMessages: ModelMessage[] = [];

  try {
    for await (const part of result.toUIMessageStream<UIMessage>({
      messageMetadata,
      generateMessageId: () => input.assistantMessageId,
      // Continue building the in-progress assistant message rather than
      // starting a new one, so `responseMessage` stays cumulative across
      // iterations and each persist overwrites a single row.
      originalMessages: input.originalMessages,
      // The turn's `start`/`finish` chunks are emitted ONCE by the workflow
      // body (`sendStreamStart` / `sendStreamFinish`). Without this the client
      // would see one per iteration and render N assistant messages.
      sendStart: false,
      sendFinish: false,
      onFinish: ({ responseMessage: finalMessage }) => {
        assertOutput(finalMessage);
        responseMessage = finalMessage;
      },
    })) {
      // A writer lock taken inside a step applies only within that step, so
      // sequential steps can share one stream. Release per part so the step's
      // request can terminate.
      assertOutput(part);
      const writer = input.writable.getWriter();
      try {
        await writer.write(part);
      } finally {
        writer.releaseLock();
      }
    }

    // `response.messages` is the assistant message for this call plus any
    // tool-result message — exactly what the next iteration needs appended.
    // (`result.responseMessages` is ai@7; this repo is on 6.0.190.)
    const [reason, response] = await Promise.all([result.finishReason, result.response]);
    finishReason = reason;
    responseMessages = response.messages;
  } catch (error) {
    if (outputRefusal) {
      // Aborting the provider in finally may reject these pending promises.
      void Promise.resolve(result.finishReason).catch(() => {});
      void Promise.resolve(result.response).catch(() => {});
      throw outputRefusal;
    }
    // Three ways a user-stop surfaces here: the stream throws AbortError; the
    // poller already flipped our signal; or `run.cancel()` closed the workflow
    // writable underneath us and the write threw something unrelated before
    // the poller noticed. Confirm the last case against the run itself so a
    // genuine failure still propagates.
    if (
      !isAbortError(error) &&
      !cancelController.signal.aborted &&
      !(await isRunCancelled(workflowRunId))
    )
      throw error;

    // User-stop. `result.finishReason` / `result.response` reject once
    // streamText aborts — swallow them so they don't surface as unhandled.
    void Promise.resolve(result.finishReason).catch(() => {});
    void Promise.resolve(result.response).catch(() => {});
    finishReason = "stop";
    // Close any tool-call parts left without a terminal result, otherwise a
    // reload renders them spinning forever. The workflow body persists it.
    if (responseMessage) responseMessage = closeOpenToolCalls(responseMessage);

    console.log("[runAgentStep] aborted", { hasResponseMessage: !!responseMessage });
    return {
      finishReason,
      ...omitReusedParts(responseMessage, previousMessage),
      responseMessages: [],
      aborted: true,
    };
  } finally {
    poller.stop();
    cancelController.abort();
    await poller.done.catch(() => {});
  }

  console.log("[runAgentStep] finish", {
    finishReason,
    hasResponseMessage: !!responseMessage,
    responseMessageCount: responseMessages.length,
  });
  return {
    finishReason,
    ...omitReusedParts(responseMessage, previousMessage),
    responseMessages,
    aborted: false,
  };
}
