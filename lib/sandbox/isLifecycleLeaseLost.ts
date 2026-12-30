import type { Tables } from "@/types/database.types";

/**
 * True when a lifecycle run should no longer act on a session: either a newer
 * run holds the lease, or the lease was released because the sandbox was
 * already paused or the session was archived and restored. Without this check
 * a run that slept through the change would resume the sandbox just to stop it.
 *
 * A cleared lease on a session that is still active is not lost: no other run
 * took over, so this one keeps managing the sandbox.
 *
 * @param session - The `sessions` row.
 * @param runId - The lease the calling run was started with.
 * @returns true when the run should exit without touching the sandbox.
 */
export function isLifecycleLeaseLost(
  session: Pick<Tables<"sessions">, "lifecycle_run_id" | "lifecycle_state">,
  runId: string,
): boolean {
  if (session.lifecycle_run_id !== null) return session.lifecycle_run_id !== runId;
  return session.lifecycle_state === null || session.lifecycle_state === "hibernated";
}
