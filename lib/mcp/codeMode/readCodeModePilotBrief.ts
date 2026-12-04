import { getVersionedFileContent } from "@/lib/github/getVersionedFileContent";
import { isRelativeRepoFilePath } from "@/lib/github/isRelativeRepoFilePath";
import { selectAccountSnapshots } from "@/lib/supabase/account_snapshots/selectAccountSnapshots";
import { verifyOAuthBearer } from "@/lib/oauth/verifyOAuthBearer";
import { checkFullOAuthRateLimit } from "../oauth/checkFullOAuthRateLimit";
import type { McpAuthInfo } from "../verifyApiKey";
import { isCodeModePilotAccount } from "./isCodeModePilotAccount";

/** Read the configured draft in the pilot account's own repo, with no submodule traversal. */
export async function readCodeModePilotBrief(auth?: McpAuthInfo) {
  const path = process.env.RECOUP_MCP_CODE_PILOT_BRIEF_PATH;
  if (
    !path ||
    !path.startsWith("releases/") ||
    !path.endsWith(".md") ||
    !isRelativeRepoFilePath(path) ||
    !auth?.extra.oauth ||
    !isCodeModePilotAccount(auth)
  ) {
    throw new Error("Pilot draft unavailable");
  }
  const current = await verifyOAuthBearer(auth.token);
  if (
    !current ||
    current.accountId !== auth.extra.oauth.accountId ||
    current.grantId !== auth.extra.oauth.grantId ||
    current.clientId !== auth.clientId ||
    current.selectedContext ||
    !current.scopes.includes("mcp:tools")
  ) {
    throw new Error("Pilot draft unavailable");
  }
  await checkFullOAuthRateLimit("code_mode_brief", current.accountId);
  const snapshots = await selectAccountSnapshots(current.accountId);
  const githubRepo = snapshots[0]?.github_repo;
  if (!githubRepo) throw new Error("Pilot draft unavailable");
  const result = await getVersionedFileContent({ githubRepo, path });
  if ("error" in result || Buffer.byteLength(result.content) > 64 * 1024) {
    throw new Error("Pilot draft unavailable");
  }
  return result;
}
