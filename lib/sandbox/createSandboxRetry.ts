import { isTemporarySandboxError } from "@/lib/sandbox/isTemporarySandboxError";

/** Waiting ends this long after the first refused request was sent. Fits a one-minute limit window. */
const MAX_WAIT_MS = 65_000;

export type SandboxRetry = {
  /** Note a refusal of a request sent at `sentAt`, so the next `run` waits as long as asked. */
  recordFailure: (error: unknown, sentAt: number) => void;
  /** Wait if asked to, then run; repeat only while the sandbox names a wait that fits. */
  run: <T>(operation: () => Promise<T>) => Promise<T>;
};

/**
 * Honour `Retry-After` across a group of sandbox requests, within one shared
 * time limit. The sandbox client already retries network errors, server errors
 * and short waits itself; it gives up at once when asked to wait over 20
 * seconds, which is the case handled here. Time the client spent on its own
 * retries counts towards the limit. A wait that would pass the limit is
 * skipped, so each operation still gets a single attempt.
 */
export function createSandboxRetry(): SandboxRetry {
  let deadline = Infinity;
  let resumeAt = 0;

  const recordFailure = (error: unknown, sentAt: number) => {
    deadline = Math.min(deadline, sentAt + MAX_WAIT_MS);
    resumeAt = Math.max(resumeAt, Date.now() + getRetryAfterMs(error));
  };

  const run = async <T>(operation: () => Promise<T>): Promise<T> => {
    for (;;) {
      const waitMs = resumeAt - Date.now();
      if (waitMs > 0 && resumeAt <= deadline) {
        await new Promise(resolve => setTimeout(resolve, waitMs));
      }
      const sentAt = Date.now();
      try {
        return await operation();
      } catch (error) {
        if (!isTemporarySandboxError(error)) throw error;
        recordFailure(error, sentAt);
        if (getRetryAfterMs(error) === 0 || resumeAt > deadline) throw error;
      }
    }
  };

  return { recordFailure, run };
}

function getRetryAfterMs(error: unknown): number {
  const headers = (error as { response?: { headers?: Headers } } | undefined)?.response?.headers;
  const seconds = parseInt(headers?.get("retry-after") ?? "", 10);
  return seconds > 0 ? seconds * 1000 : 0;
}
