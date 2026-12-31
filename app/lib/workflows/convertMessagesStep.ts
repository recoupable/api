import { assertNoRetainedFieldModelInput } from "@/lib/chat/retained-field/assertNoRetainedFieldModelInput";
import { taskToModelOutput } from "@/lib/agent/tools/taskToModelOutput";
import { convertToModelMessages, type ModelMessage, type Tool, type UIMessage } from "ai";
import { z } from "zod";

/**
 * Convert the turn's UI messages to model messages, once, before the loop.
 *
 * A `"use step"` for two reasons: `convertToModelMessages` can perform I/O
 * (it downloads file parts), which is illegal in workflow context; and the
 * result is journaled, so a replay reuses it instead of re-downloading.
 *
 * The workflow body owns the resulting array and appends each iteration's
 * `responseMessages` to it, which is how iteration N+1 sees iteration N's
 * tool results.
 *
 * Only `task` is passed as a tool, so a saved helper call sends its summary
 * back to the model, as it did live, instead of its whole transcript. Every
 * other tool's saved output is converted exactly as before.
 */
export async function convertMessagesStep(messages: UIMessage[]): Promise<ModelMessage[]> {
  "use step";

  assertNoRetainedFieldModelInput(messages);

  // Only read for `toModelOutput`. It cannot run and is never offered to a model,
  // and saved input is not checked, so the schema accepts anything.
  const savedTask: Tool = { inputSchema: z.unknown(), toModelOutput: taskToModelOutput };
  return convertToModelMessages(messages, { tools: { task: savedTask } });
}
