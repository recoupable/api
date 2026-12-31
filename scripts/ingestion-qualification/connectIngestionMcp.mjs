import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { check } from "./check.mjs";

export async function connectIngestionMcp(origin, previewHeaders, key, query) {
  const client = new Client({ name: "recoup-ingestion-qualification", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", origin), {
    requestInit: { headers: { ...previewHeaders, Authorization: "Bearer " + key } },
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      check(url.origin === origin, "Refusing an MCP request outside the selected preview");
      return fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(30000) });
    },
  });
  await client.connect(transport);
  const call = args => client.callTool({ name: "ingestion", arguments: { ...query, ...args } });
  return {
    async read(args) {
      const result = await call(args);
      check(
        !result.isError && result.content[0]?.type === "text",
        "Standard MCP ingestion call failed",
      );
      return JSON.parse(result.content[0].text);
    },
    async expectUnavailable(args) {
      const result = await call(args);
      check(
        result.isError === true && result.content[0]?.type === "text",
        "MCP unexpectedly returned an unavailable operation",
      );
      const error = JSON.parse(result.content[0].text);
      check(
        error.success === false &&
          error.message ===
            "Ingestion operation unavailable. Check authentication, workspace access and operation arguments.",
        "Unexpected MCP error response",
      );
    },
    close: () => client.close(),
  };
}
