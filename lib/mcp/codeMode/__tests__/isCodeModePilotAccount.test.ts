import { describe, expect, it, vi } from "vitest";
import { isCodeModePilotAccount } from "../isCodeModePilotAccount";
import type { McpAuthInfo } from "../../verifyApiKey";
const accountId = "10101010-0000-4000-8000-000000000000";
const auth = {
  token: "signed-test",
  clientId: "client",
  scopes: ["mcp:tools"],
  extra: { accountId, oauth: { accountId } },
} as McpAuthInfo;
describe("code-mode pilot admission", () => {
  it("requires an explicit account and a full, unselected delegated connection", () => {
    vi.stubEnv("RECOUP_MCP_CODE_PILOT_ACCOUNTS", accountId);
    try {
      expect(isCodeModePilotAccount(auth)).toBe(true);
      expect(isCodeModePilotAccount({ ...auth, scopes: ["mcp:read"] })).toBe(false);
      expect(isCodeModePilotAccount({ ...auth, extra: { accountId } })).toBe(false);
      expect(
        isCodeModePilotAccount({
          ...auth,
          extra: {
            ...auth.extra,
            oauth: {
              ...auth.extra.oauth!,
              selectedContext: { organizationId: accountId },
            },
          },
        } as McpAuthInfo),
      ).toBe(false);
      expect(isCodeModePilotAccount(undefined)).toBe(false);
      vi.stubEnv("RECOUP_MCP_CODE_PILOT_ACCOUNTS", "");
      expect(isCodeModePilotAccount(auth)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
