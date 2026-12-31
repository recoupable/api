import { createRecoupServerInfo } from "../../createRecoupServerInfo";
import { describe, it, expect } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerRecoupExtension } from "../registerRecoupExtension";

describe("Recoup extension protocol", () => {
  it("discovers sidebar and conversation entrypoints and serves a self-contained UI", async () => {
    const server = new McpServer(createRecoupServerInfo("1"));
    registerRecoupExtension(server);
    const client = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const { tools } = await client.listTools();
      const open = tools.find(tool => tool.name === "open_recoup_workflows");
      expect(open?.title).toBe("Recoup");
      expect(client.getServerVersion()?.icons).toEqual([
        {
          src: "https://api.recoupable.dev/recoup-extension-icon.svg",
          mimeType: "image/svg+xml",
          sizes: ["20x20"],
        },
      ]);
      expect(open?._meta?.["openai/ui"]).toMatchObject({
        entrypoints: [{ type: "thread" }],
      });
      const sidebar = tools.find(tool => tool.name === "open_recoup_workflows_sidebar");
      expect(sidebar?.title).toBe("Recoup");
      expect(sidebar?._meta?.["openai/ui"]).toEqual({ entrypoints: [{ type: "global" }] });
      expect(sidebar?._meta?.ui).toMatchObject({
        resourceUri: "ui://recoup/explore.html",
        visibility: ["app"],
      });
      const sidebarResult = await client.callTool({
        name: "open_recoup_workflows_sidebar",
        arguments: {},
      });
      expect(sidebarResult.structuredContent).toMatchObject({ messageTarget: "new" });
      expect(open?._meta?.ui).toMatchObject({ resourceUri: "ui://recoup/explore.html" });
      const result = await client.callTool({ name: "open_recoup_workflows", arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        title: "Recoup",
        version: 1,
        messageTarget: "active",
      });
      const resource = await client.readResource({ uri: "ui://recoup/explore.html" });
      expect(resource.contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(resource.contents[0].text).toContain("<title>Recoup</title>");
      expect(resource.contents[0].text).toContain("Create cover art");
      expect(resource.contents[0]._meta?.ui).toMatchObject({
        csp: {
          connectDomains: [],
          resourceDomains: ["https://d8j0ntlcm91z4.cloudfront.net", "https://api.recoupable.dev"],
        },
      });
    } finally {
      await client.close();
      await server.close();
    }
  });
});
