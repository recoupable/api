import { CodeModeError } from "./CodeModeError";
import type { RunReceipt } from "./codeModeReceipts";

/** Project only the scoped ledger when recovering a run, regardless of guest output. */
export function statusProjection({ runId, state, steps }: RunReceipt, cause?: CodeModeError) {
  const error =
    cause ??
    (state === "unknown"
      ? new CodeModeError("unknown")
      : state === "failed"
        ? new CodeModeError("program_failed")
        : undefined);
  // A failed program can have durable effects. Read them back before considering new work.
  const detail = error && steps.length ? { code: error.code, retry: "reconcile" } : error?.detail;
  return {
    runId,
    state: state === "unknown" ? "unknown_outcome" : state === "completed" ? "complete" : state,
    value: { steps },
    ...(detail ? { error: detail } : {}),
  };
}
