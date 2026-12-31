import { streamText, stepCountIs, tool, type LanguageModelUsage, type ModelMessage } from "ai";
import { getStepMetadata } from "workflow";
import { z } from "zod";
import { wrapToolAsyncIterable } from "@/lib/agent/contextManagement/wrapToolAsyncIterable";
import {
  ToolAbortedError,
  wrapToolsWithAbort,
} from "@/lib/agent/contextManagement/wrapToolsWithAbort";
import { buildSubagentTools } from "@/lib/agent/tools/buildSubagentTools";
import { getLastAssistantText } from "@/lib/agent/tools/getLastAssistantText";
import { getSubagentModel } from "@/lib/agent/tools/getSubagentModel";
import { HELPER_LIMITS } from "@/lib/agent/tools/helperLimits";
import { limitHelperTools } from "@/lib/agent/tools/limitHelperTools";
import { refuseHelper } from "@/lib/agent/tools/refuseHelper";
import { taskToModelOutput } from "@/lib/agent/tools/taskToModelOutput";
import { sumLanguageModelUsage } from "@/lib/agent/messageMetadata/sumLanguageModelUsage";

const SUBAGENT_STEP_LIMIT = HELPER_LIMITS.steps;
const HELPER_MINUTES = HELPER_LIMITS.helperMs / 60_000;

const taskInputSchema = z.object({
  task: z.string().describe("Short description of the task (displayed to user)"),
  instructions: z
    .string()
    .describe(
      [
        "Detailed instructions for the subagent. Include:",
        "- Goal and deliverables",
        "- Step-by-step procedure",
        "- Constraints and patterns to follow",
        "- How to verify the work",
      ].join("\n"),
    ),
});

const taskPendingToolCallSchema = z.object({
  name: z.string(),
  input: z.unknown(),
});

export type TaskPendingToolCall = z.infer<typeof taskPendingToolCallSchema>;

/**
 * Output schema mirrors open-agents' `taskOutputSchema`
 * (`packages/agent/tools/task.ts`) so the chat UI can render the same
 * live progress card and expandable subagent transcript when cut over
 * to api's `/api/chat/workflow`. The `execute` is an async generator
 * that yields multiple chunks during the subagent run; the AI SDK
 * pipes each yield through `tool-output-available`.
 */
const taskOutputSchema = z.object({
  pending: taskPendingToolCallSchema.optional(),
  toolCallCount: z.number().int().nonnegative().optional(),
  startedAt: z.number().int().nonnegative().optional(),
  modelId: z.string().optional(),
  final: z.custom<ModelMessage[]>().optional(),
  usage: z.custom<LanguageModelUsage>().optional(),
});

export type TaskToolOutput = z.infer<typeof taskOutputSchema>;

const SUBAGENT_SYSTEM_PROMPT = `You are a focused subagent invoked by a parent agent. Run autonomously — do not ask the user clarifying questions. Complete the delegated task using the tools you have, then return a concise summary of what you did.

Constraints:
- Up to ${SUBAGENT_STEP_LIMIT} tool steps total, ${HELPER_LIMITS.toolCallsPerStep} tool calls per step and ${HELPER_MINUTES} minutes
- No follow-up questions to the user
- Stay within the scope described in the task; do not pursue tangents
- End with a brief plain-text summary (no markdown headings, no bulleted action list — just what you accomplished)`;

/**
 * `task` — delegate focused, autonomous work to a subagent. The
 * subagent runs its own `streamText` loop with a curated tool set,
 * isolated from the parent's conversation history, and returns a
 * concise summary that the parent can incorporate.
 *
 * Slim port of open-agents' multi-type SUBAGENT_REGISTRY → single
 * generic subagent, but the live-progress streaming pattern is a
 * faithful port: the execute is `async function*`, yielding
 * `{pending, toolCallCount, usage, modelId, startedAt}` chunks
 * throughout the subagent run and a final `{final: ModelMessage[], …}`
 * chunk carrying the full subagent transcript for UI rendering.
 */
export const taskTool = tool({
  description: `Launch a subagent to handle complex tasks autonomously.

WHEN TO USE:
- Clearly-scoped work that can be delegated with explicit instructions
- Work where focused execution would clutter the main conversation
- Multi-step exploration / refactoring that you'd otherwise interleave with other turns

WHEN NOT TO USE (do it yourself):
- Simple, single-file or single-change edits
- Tasks where you already have all the context you need
- Ambiguous work that requires back-and-forth clarification

BEHAVIOR:
- The subagent works AUTONOMOUSLY without asking follow-up questions
- It runs up to ${SUBAGENT_STEP_LIMIT} tool steps or ${HELPER_MINUTES} minutes and then returns
- At most ${HELPER_LIMITS.atOnce} subagents run at once and ${HELPER_LIMITS.perTurn} per user message
- It returns ONLY a concise summary — internal steps are isolated from the parent

HOW TO USE:
- Provide a short \`task\` string summarizing the goal (for display)
- Provide detailed \`instructions\` including goals, steps, constraints, and verification criteria

IMPORTANT:
- Be explicit and concrete — the subagent cannot ask clarifying questions
- Include critical context (APIs, function names, file paths) in the instructions
- The parent agent does not see the subagent's internal tool calls, only its final summary`,
  inputSchema: taskInputSchema,
  outputSchema: taskOutputSchema,
  execute: async function* (
    { task, instructions },
    { experimental_context, abortSignal, messages },
  ): AsyncGenerator<TaskToolOutput> {
    const startedAt = Date.now();
    const { attempt, stepStartedAt } = getStepMetadata();
    const remainingMs = +stepStartedAt + HELPER_LIMITS.stepMs - startedAt;
    const refusal = refuseHelper({ messages, task, instructions, attempt, remainingMs });
    if (refusal) {
      yield { final: [{ role: "assistant", content: refusal }], toolCallCount: 0, startedAt };
      return;
    }

    const subagentModel = getSubagentModel(experimental_context, "task");
    const subagentModelId =
      typeof subagentModel === "string"
        ? subagentModel
        : (subagentModel as { modelId?: string }).modelId;

    let timedOut = false;
    const deadline = new AbortController();
    const timer = setTimeout(
      () => {
        timedOut = true;
        deadline.abort();
      },
      Math.min(HELPER_LIMITS.helperMs, remainingMs),
    );
    const signal = AbortSignal.any([deadline.signal, ...(abortSignal ? [abortSignal] : [])]);

    let toolCallCount = 0;
    let pending: TaskPendingToolCall | undefined;
    let usage: LanguageModelUsage | undefined;
    let steps = 0;
    let finishReason: string | undefined;
    let failed = false;
    // Transcript up to the last finished step, for a helper that is cut short.
    let final: ModelMessage[] = [];

    try {
      // `prompt` (not `messages: []`) is required — the AI SDK records zero
      // steps and throws NoOutputGeneratedError if the model has only a
      // system prompt with no user turn. Mirrors open-agents' task tool.
      const result = streamText({
        model: subagentModel,
        system: `${SUBAGENT_SYSTEM_PROMPT}\n\n## Your Task\n${task}\n\n## Instructions\n${instructions}`,
        prompt: "Complete this task and provide a summary of what you accomplished.",
        tools: wrapToolsWithAbort(limitHelperTools(buildSubagentTools()), signal),
        maxOutputTokens: HELPER_LIMITS.outputTokensPerCall,
        stopWhen: [
          stepCountIs(SUBAGENT_STEP_LIMIT),
          ({ steps }) =>
            steps.reduce((sum, step) => sum + (step.usage.totalTokens ?? 0), 0) >=
            HELPER_LIMITS.tokens,
          ({ steps }) =>
            steps.reduce((sum, step) => sum + step.toolCalls.length, 0) >=
            HELPER_LIMITS.toolCallsAsked,
        ],
        experimental_context,
        abortSignal: signal,
        onStepFinish: ({ response }) => {
          final = response.messages;
        },
      });

      // Emit an initial chunk so the UI can render elapsed time from a
      // stable timestamp and show "Subagent · 0 tools · 0 tokens" before
      // the first step finishes.
      yield { toolCallCount, startedAt, modelId: subagentModelId };

      // Raced against the signal so a model that ignores it cannot hold the step.
      const parts = wrapToolAsyncIterable(
        result.fullStream,
        signal,
        () => new ToolAbortedError("task"),
      );
      for await (const part of parts) {
        if (part.type === "error") failed = true;

        if (part.type === "tool-call") {
          toolCallCount += 1;
          pending = { name: part.toolName, input: part.input };
          yield { pending, toolCallCount, usage, startedAt, modelId: subagentModelId };
        }

        if (part.type === "finish-step") {
          steps += 1;
          finishReason = part.finishReason;
          usage = sumLanguageModelUsage(usage, part.usage);
          // Keep the last observed `pending` so task UIs don't flicker
          // back to an initializing state between subagent steps.
          yield { pending, toolCallCount, usage, startedAt, modelId: subagentModelId };
        }
      }

      if (!failed && !signal.aborted) {
        final = (await result.response).messages;
        usage ??= await result.totalUsage;
      }
    } catch (error) {
      if (abortSignal?.aborted) throw error;
      // Fail as a normal result: a thrown error would lose the transcript.
      if (!timedOut) {
        failed = true;
        console.error("[taskTool] subagent failed:", error);
      }
    } finally {
      clearTimeout(timer);
      deadline.abort();
    }
    // The user's Stop, not a limit: the caller reports it as cancelled.
    if (abortSignal?.aborted) throw new ToolAbortedError("task");

    const stopReason = timedOut
      ? "it ran out of time"
      : failed
        ? "its model request failed"
        : finishReason === "length"
          ? `it reached the ${HELPER_LIMITS.outputTokensPerCall} token limit for one reply`
          : finishReason === "tool-calls"
            ? steps >= SUBAGENT_STEP_LIMIT
              ? `it reached its limit of ${SUBAGENT_STEP_LIMIT} steps`
              : toolCallCount >= HELPER_LIMITS.toolCallsAsked
                ? "it asked for too many tool calls"
                : "it reached its token limit"
            : undefined;
    const lastText = getLastAssistantText(final);
    if (stopReason || !lastText) {
      const why = stopReason ? `stopped early because ${stopReason}` : "ended without a summary";
      const text = [
        `The subagent ${why}, after asking for ${toolCallCount} tool calls. Anything it already changed is still changed, so check before repeating work.`,
        ...(lastText ? [`Its last message was: ${lastText}`] : []),
      ].join("\n\n");
      final = [...final, { role: "assistant", content: [{ type: "text", text }] }];
    }
    yield { final, toolCallCount, usage, startedAt, modelId: subagentModelId };
  },
  /** Only the helper's last words reach the parent; see {@link taskToModelOutput}. */
  toModelOutput: taskToModelOutput,
});
