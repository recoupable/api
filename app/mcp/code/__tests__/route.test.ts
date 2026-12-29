import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { POST } from "../route";
import { queryRecoupSkills } from "@/lib/mcp/skills/queryRecoupSkills";

const fixture = vi.hoisted(() => ({
  accountId: "0df1ac03-175a-4654-b48f-ab98c27cb1d7",
  verify: vi.fn(),
  audience: vi.fn(),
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
vi.mock("@modelcontextprotocol/server/ext/skills/node", async () => {
  const { memorySkillFiles } = await import("@modelcontextprotocol/server/ext/skills");
  const guide = (name: string, description: string) =>
    `---\nname: ${name}\ndescription: ${description}\n---\nRead the draft.\n`;
  return {
    nodeSkillFiles: () =>
      memorySkillFiles({
        "release-check/SKILL.md": guide("release-check", "Check a release"),
        "release-check/references/checklist.md": "Check next.\n",
        "release-check/references/clip.bin": new Uint8Array([0, 1, 2]),
        "recoup-internal-hidden/SKILL.md": guide("recoup-internal-hidden", "Private fixture"),
        ...Object.fromEntries(
          Array.from({ length: 101 }, (_, i) => {
            const name = "z-guide-" + String(i).padStart(3, "0");
            return [name + "/SKILL.md", guide(name, "Catalog guide " + i)];
          }),
        ),
      }),
  };
});
vi.mock("@/lib/mcp/skills/resolveRecoupSkillsAudience", () => ({
  resolveRecoupSkillsAudience: fixture.audience,
}));
vi.mock("@/lib/organizations/canAccessAccount", () => ({ canAccessAccount: vi.fn() }));

function configure() {
  fixture.audience.mockResolvedValue("public");
  vi.stubEnv("RECOUP_MCP_CODE_PILOT_ACCOUNTS", fixture.accountId);
  vi.stubEnv("RECOUP_MCP_CODE_PILOT_BRIEF_PATH", "releases/demo/brief.md");
  vi.stubEnv("OAUTH_ISSUER", "http://127.0.0.1:3100/api/oauth");
  fixture.verify.mockImplementation(async token =>
    token === "opaque-fixture"
      ? {
          accountId: fixture.accountId,
          context: "personal",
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
          ...(typeof (params.uri ?? params.name) === "string"
            ? { "Mcp-Name": String(params.uri ?? params.name) }
            : {}),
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
  const server = await (await request("server/discover")).json();
  expect(server.result.capabilities.extensions["io.modelcontextprotocol/skills"]).toBeDefined();
  const skills = await (await request("skills/list")).json();
  expect(skills.result.skills[0].frontmatter).toMatchObject({
    name: "release-check",
    description: "Check a release",
  });
  expect(JSON.stringify(skills)).not.toContain("Read the draft.");
  expect(skills.result.skills).toHaveLength(100);
  expect(skills.result.nextCursor).toEqual(expect.any(String));
  const last = await (await request("skills/list", { cursor: skills.result.nextCursor })).json();
  const uri = "skill://z-guide-100/SKILL.md";
  expect(last.result.skills.map((s: { uri: string }) => s.uri)).toContain(uri);
  expect(last.result.nextCursor).toBeUndefined();
  const skill = await (await request("skills/get", { uri })).json();
  expect(skill.result.skill.frontmatter.name).toBe("z-guide-100");
  const native = await (await request("resources/read", { uri })).json();
  const file = await (
    await request("tools/call", { name: "search", arguments: { skill: "z-guide-100" } })
  ).json();
  const named = await queryRecoupSkills({ skill: "z-guide-100" }, undefined);
  expect(file.result.content).toEqual(named.content);
  expect(file.result.content[0].text).toEqual(native.result.contents[0].text);
  expect(file.result.structuredContent).toMatchObject({
    guide: { skill: "z-guide-100", file: "SKILL.md" },
  });
  const denied = await (
    await request("skills/get", { uri: "skill://recoup-internal-hidden/SKILL.md" })
  ).json();
  expect(denied.error).toBeDefined();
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

it("pages the authorized catalog, pins discovery and loads only an exact guide or supporting file", async () => {
  configure();
  const client = new Client({ name: "direct discovery test", version: "1" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: async (input, init) => POST(new Request(input, init)),
    requestInit: { headers: { Authorization: "Bearer opaque-fixture" } },
  });
  try {
    await client.connect(transport);
    const search = (args: Record<string, unknown>) =>
      client.callTool({ name: "search", arguments: args });
    const page = async (args: Record<string, unknown>) => {
      const result = await search(args);
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result)).not.toMatch(
        /Read the draft|Check next|clip.bin|recoup-internal-hidden/,
      );
      const data = result.structuredContent as {
        revision: string;
        items: { skill: string }[];
        nextCursor?: string;
      };
      expect(data.items.length).toBeLessThanOrEqual(8);
      return data;
    };
    const first = await page({});
    expect(first.items[0]).toEqual({ skill: "release-check", summary: "Check a release" });
    const seen = first.items.map(item => item.skill);
    let cursor = first.nextCursor;
    expect(cursor).toEqual(expect.any(String));
    for (let i = 0; cursor && i < 16; ++i) {
      const next = await page({ cursor });
      expect(next.revision).toBe(first.revision);
      seen.push(...next.items.map(item => item.skill));
      cursor = next.nextCursor;
    }
    expect(cursor).toBeUndefined();
    expect(seen).toHaveLength(102);
    expect(new Set(seen).size).toBe(102);
    expect(seen.at(-1)).toBe("z-guide-100");
    const mixed = await page({ query: "catalog" });
    expect(mixed.items).toContainEqual(
      expect.objectContaining({ id: "select_catalogs", effect: "read" }),
    );
    expect(mixed.items).toContainEqual(expect.objectContaining({ skill: "z-guide-000" }));
    const next = await page({ cursor: mixed.nextCursor });
    expect(next.items[0].skill).toBe("z-guide-007");
    const exact = await search({ id: "select_catalogs" });
    expect(exact.structuredContent).toMatchObject({
      revision: first.revision,
      items: [
        {
          id: "select_catalogs",
          effect: "read",
          detail: { args: { type: "object" }, example: expect.stringContaining("recoup.read") },
        },
      ],
    });
    const guide = await search({ skill: "release-check", file: "references/checklist.md" });
    expect(guide.structuredContent).toEqual({
      revision: first.revision,
      guide: { skill: "release-check", file: "references/checklist.md" },
    });
    expect(guide.content).toEqual([{ type: "text", text: "Check next.\n" }]);
    const binary = await search({ skill: "release-check", file: "references/clip.bin" });
    expect(binary.content).toMatchObject([{ type: "resource", resource: { blob: "AAEC" } }]);
    const denied = await search({ skill: "recoup-internal-hidden" });
    expect(denied.isError).toBe(true);
    for (const args of [{ skill: "guessed" }, { skill: "release-check", file: "private.md" }]) {
      const unknown = await search(args);
      expect(unknown.isError).toBe(true);
      expect(unknown.content).toEqual(denied.content);
    }
    expect((await search({ cursor: first.nextCursor + "x" })).isError).toBe(true);
    fixture.audience.mockResolvedValue("all");
    expect((await search({ cursor: first.nextCursor })).isError).toBe(true);
    const staff = await search({ skill: "recoup-internal-hidden" });
    expect(staff.isError).not.toBe(true);
    fixture.audience.mockResolvedValue("public");
    expect((await search({ skill: "recoup-internal-hidden" })).isError).toBe(true);
    const stale = await client.callTool({
      name: "execute",
      arguments: {
        source: "async r => r.read('select_catalogs',{})",
        revision: "stale",
      },
    });
    expect(stale.isError).toBe(true);
  } finally {
    await client.close();
  }
});
