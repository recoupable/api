import { z } from "zod";
import type { McpAuthInfo } from "../verifyApiKey";
import { authorizeCodeModeConnection } from "./authorizeCodeModeConnection";
import { CodeModeError } from "./CodeModeError";
import { requestKeySchema, runReceipt } from "./codeModeReceipts";
import { getCodeModeDiscovery } from "./getCodeModeDiscovery";
import type { CodeModeReviewProfile } from "./getCodeModeReviewProfile";
import { runCodeModeAction } from "./runCodeModeAction";
import { runCodeModeProgram } from "./runCodeModeProgram";
import { statusProjection } from "./statusProjection";
import type { CodeModeExtra, CodeModeOperations } from "./types";

export const readInput = z.strictObject({
  source: z
    .string()
    .min(1)
    .max(8192)
    .describe("Async JavaScript function expression (recoup, params) => result"),
  params: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("JSON data for the program, separate from JavaScript"),
  revision: z.string().min(1).max(128).optional().describe("Catalog revision from search"),
});
export const executeInput = readInput.partial().extend({
  requestKey: requestKeySchema.optional().describe("Stable run key retained by the caller"),
  runId: z.uuid().optional().describe("Read the saved run by its server-issued ID"),
  resume: z
    .literal(true)
    .optional()
    .describe("With runId only. This pilot has no paused steps and returns status."),
});

/** Read and receipt lookups never acquire a lease. Only an explicit keyed program can act. */
export async function executeCodeMode(
  input: z.infer<typeof executeInput>,
  extra: CodeModeExtra,
  catalog: CodeModeOperations,
  profile?: CodeModeReviewProfile,
) {
  const auth = extra.authInfo as McpAuthInfo | undefined;
  if (!auth) throw new CodeModeError("denied");
  const { source, requestKey, revision, runId, resume } = input;
  const check = (signal: AbortSignal, context = false) =>
    authorizeCodeModeConnection(auth, profile, signal, context);
  if (!source) {
    if (!profile || !!runId === !!requestKey || revision || input.params || (resume && !runId))
      throw new CodeModeError("invalid");
    const { callCodeModeRpc } = await import("@/lib/supabase/mcp_code_runs/callCodeModeRpc");
    const status = runReceipt.parse(
      await callCodeModeRpc(await check(extra.signal), "read_mcp_code_run", {
        p_run_id: runId ?? null,
        p_request_key: requestKey ?? null,
      }),
    );
    if (runId && status.runId !== runId) throw new CodeModeError("denied");
    return statusProjection(status);
  }
  const params = input.params ?? {};
  if (runId || resume || Buffer.byteLength(JSON.stringify(params)) > 64 * 1024)
    throw new CodeModeError("invalid");
  if (requestKey && (!revision || profile?.mode !== "review")) throw new CodeModeError("denied");
  const scope = await check(extra.signal);
  if (revision && (await getCodeModeDiscovery(catalog, scope, auth)).revision !== revision)
    throw new CodeModeError("stale");

  const read = async (id: string, args: unknown, signal: AbortSignal) => {
    const operation = catalog.get(id);
    if (!operation || operation.effect === "write") throw new CodeModeError("denied");
    const validated = z.record(z.string(), z.unknown()).parse(operation.schema.parse(args));
    return operation.read(validated, extra, await check(signal, operation.context));
  };
  if (requestKey && revision) {
    const { callCodeModeRpc } = await import("@/lib/supabase/mcp_code_runs/callCodeModeRpc");
    return runCodeModeAction(
      { source, params, requestKey, revision },
      catalog,
      check,
      read,
      extra.signal,
      callCodeModeRpc,
    );
  }
  const value = await runCodeModeProgram({ source, params, signal: extra.signal, read });
  return { state: "complete", value };
}
