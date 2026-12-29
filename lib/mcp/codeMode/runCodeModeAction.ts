import { createHash } from "node:crypto";
import { z } from "zod";
import { contextToolOperations } from "../oauth/contextToolOperations";
import { releaseCaseOperationSchemas } from "@/lib/context/releaseCaseOperationSchemas";
import { CodeModeError } from "./CodeModeError";
import type { CodeModeScope } from "./authorizeCodeModeConnection";
import { admissionReceipt, runReceipt, stepReceipt } from "./codeModeReceipts";
import { statusProjection } from "./statusProjection";
import { runCodeModeProgram } from "./runCodeModeProgram";
import type { CodeModeOperations } from "./types";

type Program = Parameters<typeof runCodeModeProgram>[0];
type Check = (signal: AbortSignal, context?: boolean) => Promise<CodeModeScope>;
type Storage = typeof import("@/lib/supabase/mcp_code_runs/callCodeModeRpc").callCodeModeRpc;
type Action = {
  source: string;
  params: Program["params"];
  requestKey: string;
  revision: string;
};

function programDigest({ source, params, revision }: Action) {
  const encoded = JSON.stringify(["review-v1", revision, source, params], (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(key => [key, value[key]]),
        )
      : value,
  );
  return createHash("sha256").update(encoded).digest("hex");
}

/** Only the first admission receives the server-only lease that can start a program. */
export async function runCodeModeAction(
  input: Action,
  catalog: CodeModeOperations,
  check: Check,
  read: Program["read"],
  signal: AbortSignal,
  rpc: Storage,
) {
  const digest = programDigest(input);
  const admission = admissionReceipt.safeParse(
    await rpc(await check(signal), "admit_mcp_code_run", {
      p_request_key: input.requestKey,
      p_digest: digest,
    }),
  );
  if (!admission.success) throw new CodeModeError("unknown");
  const { runId, lease } = admission.data;
  if (!lease) return statusProjection(admission.data);
  const claim = { p_run_id: runId, p_lease: lease };
  let failure: CodeModeError | undefined;
  let pending = false;
  let inFlight = false;
  let value: unknown;
  try {
    value = await runCodeModeProgram({
      ...input,
      read,
      signal,
      async act(id, args, key, active) {
        if (failure) throw failure;
        if (pending) {
          failure = new CodeModeError("invalid");
          throw failure;
        }
        pending = true;
        try {
          const operation = catalog.get(id);
          if (
            id !== contextToolOperations.review_release_case.name ||
            operation?.effect !== "write"
          )
            throw new CodeModeError("denied");
          const parsed = operation.schema.parse(args) as Record<string, unknown>;
          const review = releaseCaseOperationSchemas[3].parse({
            ...parsed,
            action: "review_release_case",
            idempotency_key: key,
          });
          const scope = await check(active, true);
          if (failure || active.aborted) throw failure ?? new CodeModeError("canceled");
          inFlight = true;
          const saved = await rpc(scope, "review_mcp_code_release_case", {
            ...claim,
            p_step_key: review.idempotency_key,
            p_request: review.request_id,
            p_fingerprint: review.fingerprint,
            p_note: review.note,
          });
          const receipt = stepReceipt.safeParse(saved);
          if (!receipt.success) throw new CodeModeError("unknown");
          return receipt.data;
        } catch (error) {
          // Even a guest that catches the exception cannot proceed past an uncertain effect.
          failure =
            error instanceof CodeModeError
              ? error
              : new CodeModeError(error instanceof z.ZodError ? "invalid" : "unknown");
          throw failure;
        } finally {
          pending = false;
          inFlight = false;
        }
      },
    });
  } catch {
    failure ??= new CodeModeError(signal.aborted ? "canceled" : "program_failed");
  }
  if (inFlight) failure = new CodeModeError("unknown");
  const terminal = failure
    ? failure.code === "unknown" || failure.code === "canceled"
      ? "unknown"
      : "failed"
    : "completed";
  try {
    const receipt = runReceipt.parse(
      await rpc(await check(signal), "finish_mcp_code_run", {
        ...claim,
        p_state: terminal,
      }),
    );
    if (receipt.runId !== runId || receipt.state !== terminal) throw new CodeModeError("unknown");
    return failure ? statusProjection(receipt, failure) : { runId, state: "complete", value };
  } catch (error) {
    // The grant may have been withdrawn or the final response lost. Do not return guest data.
    const denied = error instanceof CodeModeError && error.code === "denied";
    return {
      runId,
      state: denied ? "denied" : "unknown_outcome",
      error: new CodeModeError(denied ? "denied" : "unknown").detail,
    };
  }
}
