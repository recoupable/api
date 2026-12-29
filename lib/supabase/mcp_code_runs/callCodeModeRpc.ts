import { CodeModeError } from "@/lib/mcp/codeMode/CodeModeError";
import type { CodeModeScope } from "@/lib/mcp/codeMode/authorizeCodeModeConnection";
import supabase from "../serverClient";

type RunLease = { p_run_id: string; p_lease: string };
type Operations = {
  admit_mcp_code_run: { p_request_key: string; p_digest: string };
  read_mcp_code_run: { p_request_key: string | null; p_run_id: string | null };
  review_mcp_code_release_case: RunLease & {
    p_step_key: string;
    p_request: string;
    p_fingerprint: string;
    p_note: string;
  };
  finish_mcp_code_run: RunLease & { p_state: "completed" | "failed" | "unknown" };
};
const failures = new Map<string, CodeModeError["code"]>([
  ["23505", "conflict"],
  ["42501", "denied"],
  ["40001", "stale"],
  ["22023", "invalid"],
]);

/** Call the private receipt transactions once. A lost response always requires lookup. */
export async function callCodeModeRpc<Name extends keyof Operations>(
  { actor, owner, binding }: CodeModeScope,
  name: Name,
  args: Operations[Name],
): Promise<unknown> {
  // Generated Supabase types follow the independently released migration.
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    name: Name,
    params: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
  try {
    const { data, error } = await rpc(name, {
      ...args,
      p_actor: actor,
      p_owner: owner,
      p_binding: binding,
    });
    if (error) throw new CodeModeError(failures.get(error.code ?? "") ?? "unknown");
    return data;
  } catch (error) {
    throw error instanceof CodeModeError ? error : new CodeModeError("unknown");
  }
}
