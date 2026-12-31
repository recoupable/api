import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { registerCodeModeTools } from "../registerCodeModeTools";
import type { CodeModeOperations } from "../types";

vi.mock("../../skills/queryRecoupSkills", () => ({
  queryRecoupSkills: vi.fn(async () => ({
    content: [
      {
        type: "text",
        text: JSON.stringify({
          skills: [{ name: "release-check", description: "Check a release" }],
        }),
      },
    ],
  })),
}));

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
