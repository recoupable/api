import { updateSessionWhere } from "@/lib/supabase/sessions/updateSessionWhere";

/**
 * Workflow step that clears `lifecycle_run_id` only if it still
 * matches the supplied `runId`. Used at the end of a workflow run to
 * release the lease without clobbering one that's been reclaimed by
 * a kick. The check and the write are one update: a run whose lease is
 * cleared by someone else can no longer pause the sandbox.
 *
 * @param sessionId - The session id.
 * @param runId - The lease this workflow owned; only clear if it
 *   still matches.
 */
export async function clearLifecycleRunIdIfOwned(sessionId: string, runId: string): Promise<void> {
  "use step";

  try {
    await updateSessionWhere(sessionId, { lifecycle_run_id: runId }, { lifecycle_run_id: null });
  } catch (error) {
    console.error("[clearLifecycleRunIdIfOwned] could not release the lease", sessionId, error);
  }
}
