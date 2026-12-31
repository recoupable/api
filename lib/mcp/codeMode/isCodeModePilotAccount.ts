import type { McpAuthInfo } from "../verifyApiKey";

/** Admit explicitly named test accounts through an existing full OAuth grant. */
export function isCodeModePilotAccount(auth?: McpAuthInfo): boolean {
  const access = auth?.extra.oauth;
  return Boolean(
    auth &&
      access &&
      !access.selectedContext &&
      auth.scopes.includes("mcp:tools") &&
      (process.env.RECOUP_MCP_CODE_PILOT_ACCOUNTS ?? "")
        .split(",")
        .map(value => value.trim())
        .includes(access.accountId),
  );
}
