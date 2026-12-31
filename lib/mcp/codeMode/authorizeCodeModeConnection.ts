import { createHash } from "node:crypto";
import { getOAuthResourceMetadata } from "@/lib/oauth/getOAuthResourceMetadata";
import { verifyOAuthBearer } from "@/lib/oauth/verifyOAuthBearer";
import type { McpAuthInfo } from "../verifyApiKey";
import { checkFullOAuthRateLimit } from "../oauth/checkFullOAuthRateLimit";
import { CodeModeError } from "./CodeModeError";
import { getCodeModeReviewProfile, type CodeModeReviewProfile } from "./getCodeModeReviewProfile";
import { isCodeModePilotAccount } from "./isCodeModePilotAccount";

export type CodeModeScope = { actor: string; owner: string; binding: string };

/** Recheck the original account, workspace and live grant at every broker boundary. */
export async function authorizeCodeModeConnection(
  auth: McpAuthInfo | undefined,
  profile: CodeModeReviewProfile | undefined,
  signal?: AbortSignal,
  context = false,
): Promise<CodeModeScope> {
  const previous = auth?.extra.oauth;
  if (!auth || !previous || !isCodeModePilotAccount(auth)) throw new CodeModeError("denied");
  const { resolveAccountId } = await import("../resolveAccountId");
  const { accountId } = await resolveAccountId({ authInfo: auth, accountIdOverride: undefined });
  if (!accountId || accountId !== previous.accountId) throw new CodeModeError("denied");

  if (context) {
    await checkFullOAuthRateLimit("context", accountId).catch(() => {
      throw new CodeModeError("unavailable");
    });
  }
  if (profile) {
    const { authorizeContextOwner } = await import("@/lib/context/authorizeContextOwner");
    await authorizeContextOwner(accountId, profile.organizationId).catch(() => {
      throw new CodeModeError("denied");
    });
  }
  const current = await verifyOAuthBearer(auth.token);
  if (
    !current ||
    current.accountId !== accountId ||
    !current.grantId ||
    !current.clientId ||
    current.grantId !== previous.grantId ||
    current.clientId !== auth.clientId ||
    current.clientId !== previous.clientId ||
    current.resource !== previous.resource ||
    current.selectedContext ||
    !current.scopes.includes("mcp:tools") ||
    !Number.isFinite(current.expiresAt) ||
    current.expiresAt <= Date.now() / 1000 ||
    current.resource !== getOAuthResourceMetadata(process.env.OAUTH_ISSUER ?? "").resource ||
    JSON.stringify(getCodeModeReviewProfile(current)) !== JSON.stringify(profile)
  )
    throw new CodeModeError("denied");
  if (signal?.aborted) throw new CodeModeError("canceled");

  // Refreshing a bearer or disabling new writes preserves access to the same grant's receipts.
  const owner = profile?.organizationId ?? accountId;
  const binding = createHash("sha256")
    .update(
      JSON.stringify([
        "mcp-code-review-v1",
        accountId,
        owner,
        current.clientId,
        current.grantId,
        current.resource,
        profile?.requestIds.slice().sort(),
      ]),
    )
    .digest("hex");
  return { actor: accountId, owner, binding };
}
