import { getWorld } from "workflow/runtime";

/**
 * Reads only a workflow run's status, for callers that poll it.
 *
 * `getRun(runId).status` loads the whole run on every read, including its
 * input. For a chat run the input is the full message history.
 *
 * @param runId - The workflow run id.
 * @returns The run's status. Rejects as `getRun(runId).status` does.
 */
export async function getWorkflowRunStatus(runId: string) {
  const run = await getWorld().runs.get(runId, { resolveData: "none" });
  return run.status;
}
