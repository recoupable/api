import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { registerCodeModeTools } from "../registerCodeModeTools";
import type { CodeModeOperations } from "../types";

const access = {
  accountId: "10101010-0000-4000-8000-000000000001",
  clientId: "direct",
  grantId: "synthetic",
  resource: "http://127.0.0.1:3100/mcp",
  scopes: ["mcp:tools"],
  expiresAt: 9999999999,
};
vi.mock("@/lib/oauth/verifyOAuthBearer", () => ({ verifyOAuthBearer: async () => access }));
vi.mock("@/lib/organizations/canAccessAccount", () => ({ canAccessAccount: vi.fn() }));
vi.mock("../../skills/resolveRecoupSkillsAudience", () => ({
  resolveRecoupSkillsAudience: async () => "public",
}));
vi.mock("../../skills/getRecoupSkills", () => ({
  getRecoupSkills: async () => ({
    entries: [
      {
        frontmatter: { name: "release-check", description: "Check a release" },
        resources: [],
      },
    ],
  }),
}));
vi.mock("../../oauth/checkFullOAuthRateLimit", () => ({ checkFullOAuthRateLimit: vi.fn() }));
beforeEach(() => {
  vi.stubEnv("RECOUP_MCP_CODE_PILOT_ACCOUNTS", access.accountId);
  vi.stubEnv("OAUTH_ISSUER", "http://127.0.0.1:3100/api/oauth");
});
afterEach(() => vi.unstubAllEnvs());

describe("Recoup code-mode MCP tools", () => {
  const close: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(close.splice(0).map(fn => fn()));
  });

  async function connect() {
    const server = new McpServer({ name: "Recoup test", version: "0" });
    const read = vi.fn(async () => ({ catalogue: "Northstar" }));
    const ops: CodeModeOperations = new Map([
      [
        "release-check",
        {
          description: "Read release metadata",
          schema: z.strictObject({}),
          example: "async r => r.read('release-check',{})",
          read,
        },
      ],
      [
        "select_catalogs",
        {
          description: "List catalogs",
          schema: z.object({}).strict(),
          example: "async recoup => recoup.read('select_catalogs', {})",
          read,
        },
      ],
    ]);
    registerCodeModeTools(server, ops);
    const client = new Client({ name: "test", version: "0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const send = clientTransport.send.bind(clientTransport);
    vi.spyOn(clientTransport, "send").mockImplementation((message, options) =>
      send(message, {
        ...options,
        authInfo: {
          token: "synthetic",
          scopes: access.scopes,
          clientId: access.clientId,
          extra: { accountId: access.accountId, oauth: access },
        },
      }),
    );
    close.push(
      () => client.close(),
      () => server.close(),
    );
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return { client, read };
  }

  it("exposes two tools, discovers operation schemas and composes a supported read", async () => {
    const { client, read } = await connect();
    expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual([
      "execute",
      "search",
    ]);
    const found = await client.callTool({ name: "search", arguments: { id: "select_catalogs" } });
    expect(JSON.stringify(found)).toContain("List catalogs");
    const result = await client.callTool({
      name: "execute",
      arguments: {
        source: "async recoup => await recoup.read('select_catalogs', {})",
      },
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).toContain("Northstar");
    expect(read).toHaveBeenCalledOnce();
  });

  it("does not confuse an exact operation with a guide of the same name", async () => {
    const { client, read } = await connect();
    const lookup = await client.callTool({ name: "search", arguments: { id: "release-check" } });
    expect(lookup.structuredContent).toMatchObject({
      items: [
        { id: "release-check", effect: "read", detail: { example: expect.any(String) } },
        { skill: "release-check", summary: "Check a release" },
      ],
    });
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps skills accessible and rejects unknown operations and owner overrides before dispatch", async () => {
    const { client, read } = await connect();
    const found = await client.callTool({ name: "search", arguments: { query: "release" } });
    expect(JSON.stringify(found)).toContain("release-check");
    for (const source of [
      "async recoup => recoup.read('send_email', {})",
      "async recoup => recoup.read('select_catalogs', {account_id: 'other'})",
      "async recoup => recoup.act('select_catalogs', {})",
    ]) {
      const result = await client.callTool({ name: "execute", arguments: { source } });
      expect(result.isError).toBe(true);
    }
    expect(read).not.toHaveBeenCalled();
  });
});
