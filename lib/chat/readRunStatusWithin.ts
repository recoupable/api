import { getWorkflowRunStatus } from "@/lib/chat/getWorkflowRunStatus";

type RunStatus = Awaited<ReturnType<typeof getWorkflowRunStatus>>;

/**
 * Reads only a run's status, waiting no longer than `timeoutMs`. Returns
 * `undefined` when the status is unknown: the read failed or took longer.
 */
export async function readRunStatusWithin(
  runId: string,
  timeoutMs: number,
): Promise<RunStatus | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>(resolve => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  try {
    return await Promise.race([getWorkflowRunStatus(runId).catch(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
