import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { POST } from "../route";

const fixture = vi.hoisted(() => ({
  accountId: "0df1ac03-175a-4654-b48f-ab98c27cb1d7",
  verify: vi.fn(),
}));
const endpoint = new URL("http://127.0.0.1:3100/mcp/code");

vi.mock("@/lib/mcp/codeMode/readCodeModePilotBrief", () => ({
  readCodeModePilotBrief: async (auth: { extra?: { accountId?: string } } | undefined) => {
    if (auth?.extra?.accountId !== fixture.accountId) throw new Error("No scoped account");
    return { content: "Fictional draft text", sha: "a".repeat(40) };
  },
}));
vi.mock("@/lib/oauth/verifyOAuthBearer", () => ({ verifyOAuthBearer: fixture.verify }));
vi.mock("@/lib/mcp/oauth/checkFullOAuthRateLimit", () => ({ checkFullOAuthRateLimit: vi.fn() }));
vi.mock("@/lib/mcp/codeMode/createCodeModeOperations", () => ({
  createCodeModeOperations: () =>
    new Map([
      [
        "select_catalogs",
        {
          description: "List catalogs",
          schema: z.object({}).strict(),
          example: "async recoup => recoup.read('select_catalogs', {})",
          read: async () => ({ catalogs: [{ name: "Northstar Demo" }] }),
        },
      ],
    ]),
}));
vi.mock("@/lib/mcp/skills/getRecoupSkills", async () => {
  const { SkillsExtension, memorySkillFiles } = await import(
    "@modelcontextprotocol/server/ext/skills"
  );
  return {
    getRecoupSkills: () =>
      SkillsExtension.load(
        memorySkillFiles({
          "release-check/SKILL.md":
            "---\nname: release-check\ndescription: Check a release\n---\nRead the draft.\n",
        }),
        { strict: true },
      ),
  };
});
vi.mock("@/lib/mcp/skills/resolveRecoupSkillsAudience", () => ({
  resolveRecoupSkillsAudience: vi.fn(async () => "public"),
}));

function configure() {
  vi.stubEnv("RECOUP_MCP_CODE_PILOT_ACCOUNTS", fixture.accountId);
  vi.stubEnv("RECOUP_MCP_CODE_PILOT_BRIEF_PATH", "releases/demo/brief.md");
  vi.stubEnv("OAUTH_ISSUER", "http://127.0.0.1:3100/api/oauth");
  fixture.verify.mockImplementation(async token =>
    token === "opaque-fixture"
      ? {
          accountId: fixture.accountId,
          clientId: "test-client",
          grantId: "test-grant",
          scopes: ["mcp:tools"],
          resource: "http://127.0.0.1:3100/mcp",
          expiresAt: 9999999999,
        }
      : undefined,
  );
}
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("installs exactly two tools via the MCP client's HTTP transport", async () => {
  configure();
  const client = new Client({ name: "local Recoup pilot qualification", version: "1" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: async (input, init) => POST(new Request(input, init)),
    requestInit: { headers: { Authorization: "Bearer opaque-fixture" } },
  });
  try {
    await client.connect(transport);
    expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual([
      "execute",
      "search",
    ]);
    const result = await client.callTool({
      name: "execute",
      arguments: {
        source:
          "async recoup => { const data = await recoup.read('select_catalogs', {}); return data.catalogs[0].name; }",
      },
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).toContain("Northstar Demo");
    const brief = await client.readResource({ uri: "recoup://release-brief/draft" });
    expect(brief.contents[0]).toMatchObject({ text: "Fictional draft text" });
  } finally {
    await client.close();
  }
});

it("negotiates Skills separately from tools for modern clients", async () => {
  configure();
  const request = (method: string, params: Record<string, unknown> = {}) =>
    POST(
      new Request(endpoint, {
        method: "POST",
        headers: {
          Authorization: "Bearer opaque-fixture",
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          "Mcp-Method": method,
          ...(typeof params.uri === "string" ? { "Mcp-Name": params.uri } : {}),
          "MCP-Protocol-Version": "2026-07-28",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": { name: "fixture", version: "1" },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
    );
  const tools = await (await request("tools/list")).json();
  expect(tools.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
    "execute",
    "search",
  ]);
  const skills = await (await request("skills/list")).json();
  expect(skills.result.skills[0].frontmatter).toMatchObject({
    name: "release-check",
    description: "Check a release",
  });
  expect(JSON.stringify(skills)).not.toContain("Read the draft.");
  const brief = await (
    await request("resources/read", { uri: "recoup://release-brief/draft" })
  ).json();
  expect(brief.error).toBeUndefined();
  expect(brief.result.contents[0]).toMatchObject({ text: "Fictional draft text" });
});

it("is off by default and rejects unknown or non-enrolled bearer accounts", async () => {
  vi.stubEnv("RECOUP_MCP_CODE_PILOT_ACCOUNTS", "");
  expect((await POST(new Request(endpoint, { method: "POST" }))).status).toBe(404);
  configure();
  expect((await POST(new Request(endpoint, { method: "POST" }))).status).toBe(401);
  vi.stubEnv("RECOUP_MCP_CODE_PILOT_ACCOUNTS", "outside");
  expect(
    (
      await POST(
        new Request(endpoint, {
          method: "POST",
          headers: { Authorization: "Bearer opaque-fixture" },
        }),
      )
    ).status,
  ).toBe(403);
});
