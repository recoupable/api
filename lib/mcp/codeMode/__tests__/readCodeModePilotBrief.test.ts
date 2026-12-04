import { describe, expect, it, vi } from "vitest";
import { readCodeModePilotBrief } from "../readCodeModePilotBrief";
import type { McpAuthInfo } from "../../verifyApiKey";
import { getVersionedFileContent } from "@/lib/github/getVersionedFileContent";
import { selectAccountSnapshots } from "@/lib/supabase/account_snapshots/selectAccountSnapshots";
import { verifyOAuthBearer } from "@/lib/oauth/verifyOAuthBearer";

vi.mock("@/lib/github/getVersionedFileContent", () => ({ getVersionedFileContent: vi.fn() }));
vi.mock("@/lib/supabase/account_snapshots/selectAccountSnapshots", () => ({
  selectAccountSnapshots: vi.fn(),
}));
vi.mock("@/lib/oauth/verifyOAuthBearer", () => ({ verifyOAuthBearer: vi.fn() }));

vi.mock("../../oauth/checkFullOAuthRateLimit", () => ({ checkFullOAuthRateLimit: vi.fn() }));

const accountId = "0df1ac03-175a-4654-b48f-ab98c27cb1d7";
const access = {
  accountId,
  clientId: "client",
  grantId: "grant",
  scopes: ["mcp:tools"],
  expiresAt: 9999999999,
  context: "personal",
  resource: "https://api.example/mcp",
} as const;
const auth = {
  token: "opaque",
  clientId: "client",
  scopes: ["mcp:tools"],
  extra: { accountId, oauth: access },
} as unknown as McpAuthInfo;

describe("scoped pilot file read", () => {
  it("reads a configured UTF-8 draft and refuses expired grants and unsafe paths", async () => {
    vi.stubEnv("RECOUP_MCP_CODE_PILOT_ACCOUNTS", accountId);
    vi.stubEnv("RECOUP_MCP_CODE_PILOT_BRIEF_PATH", "releases/demo/brief/launch.md");
    try {
      vi.mocked(verifyOAuthBearer).mockResolvedValue(
        access as unknown as Awaited<ReturnType<typeof verifyOAuthBearer>>,
      );
      vi.mocked(selectAccountSnapshots).mockResolvedValue([
        { github_repo: "https://github.com/test-workspace/disposable" },
      ] as unknown as Awaited<ReturnType<typeof selectAccountSnapshots>>);
      vi.mocked(getVersionedFileContent).mockResolvedValue({
        content: "“exact”\n`line`",
        sha: "a".repeat(40),
      });
      await expect(readCodeModePilotBrief(auth)).resolves.toEqual({
        content: "“exact”\n`line`",
        sha: "a".repeat(40),
      });
      expect(selectAccountSnapshots).toHaveBeenCalledWith(accountId);
      expect(getVersionedFileContent).toHaveBeenCalledWith({
        githubRepo: "https://github.com/test-workspace/disposable",
        path: "releases/demo/brief/launch.md",
      });
      vi.mocked(verifyOAuthBearer).mockResolvedValue(undefined);
      await expect(readCodeModePilotBrief(auth)).rejects.toThrow();
      vi.stubEnv("RECOUP_MCP_CODE_PILOT_BRIEF_PATH", "releases/../secrets.md");
      await expect(readCodeModePilotBrief(auth)).rejects.toThrow();
      expect(getVersionedFileContent).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
