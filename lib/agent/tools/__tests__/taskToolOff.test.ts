import { expect, it, vi } from "vitest";
import { HELPERS_ENABLED } from "@/lib/agent/tools/helperLimits";
import { taskTool, type TaskToolOutput } from "@/lib/agent/tools/taskTool";

vi.mock("workflow", () => ({
  getStepMetadata: () => ({ attempt: 1, stepStartedAt: new Date() }),
}));

// Turning helpers on needs a billing decision first, so it must change a test.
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
