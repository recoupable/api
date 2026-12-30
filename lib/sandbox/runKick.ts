import { start } from "workflow/api";
import { sandboxLifecycleWorkflow } from "@/app/workflows/sandboxLifecycleWorkflow";
import { createLifecycleRunId } from "@/lib/sandbox/createLifecycleRunId";
import { hasActiveStreamForSession } from "@/lib/sandbox/hasActiveStreamForSession";
import { isLifecycleRunStale } from "@/lib/sandbox/isLifecycleRunStale";
import { shouldStartLifecycle } from "@/lib/sandbox/shouldStartLifecycle";
import { selectSessions } from "@/lib/supabase/sessions/selectSessions";
import { updateSessionWhere } from "@/lib/supabase/sessions/updateSessionWhere";
import type { SandboxLifecycleReason } from "@/lib/sandbox/sandboxLifecycleTypes";

interface RunKickInput {
  sessionId: string;
  reason: SandboxLifecycleReason;
}

/**
 * The async chain that the lifecycle kick runs in the background:
 *
 *   1. Read the session row
 *   2. Treat a stale lease (workflow crashed) as free. A long chat turn
 *      also looks stale, so leave the lease alone until the turn ends:
 *      nothing can be paused before then, and otherwise every status poll
 *      would start another run
 *   3. Skip if the session isn't in a shape where lifecycle makes sense
 *      (`shouldStartLifecycle` already filters out rows that already
 *      have a `lifecycle_run_id` — best-effort concurrency guard)
 *   4. Generate a fresh run id and write it to the session row, unless
 *      another kick took the lease or the current run began pausing
 *      since step 1
 *   5. `start()` the Vercel Workflow run
 *   6. On `start()` failure, clear the lease so retry can succeed
 *
 * Errors are caught at the call site (`kickSandboxLifecycleWorkflow`)
 * and never surface to the request — this is fire-and-forget by
 * design.
 */
export async function runKick(input: RunKickInput): Promise<void> {
  const rows = (await selectSessions({ id: input.sessionId })) ?? [];
  const session = rows[0];
  if (!session) return;

  const isStale = isLifecycleRunStale(session);
  if (isStale && (await hasActiveStreamForSession(input.sessionId))) return;

  if (!shouldStartLifecycle(isStale ? { ...session, lifecycle_run_id: null } : session)) return;

  const runId = createLifecycleRunId();
  const { lifecycle_run_id, lifecycle_state } = session;
  const claimed = await updateSessionWhere(
    input.sessionId,
    { lifecycle_run_id, lifecycle_state },
    { lifecycle_run_id: runId },
  );
  if (!claimed) return;

  try {
    const run = await start(sandboxLifecycleWorkflow, [input.sessionId, input.reason, runId]);
    console.log(
      `[kickSandboxLifecycleWorkflow] started run ${run.runId} for session ${input.sessionId} (reason=${input.reason})`,
    );
  } catch (error) {
    console.error(
      `[kickSandboxLifecycleWorkflow] failed to start workflow for session ${input.sessionId}; clearing lease:`,
      error,
    );
    await updateSessionWhere(
      input.sessionId,
      { lifecycle_run_id: runId },
      { lifecycle_run_id: null },
    );
  }
}
