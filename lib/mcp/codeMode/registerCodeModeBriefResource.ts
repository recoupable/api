import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpAuthInfo } from "../verifyApiKey";
import { readCodeModePilotBrief } from "./readCodeModePilotBrief";

/** Provide an ordinary file read through the existing resource interface. */
export function registerCodeModeBriefResource(server: McpServer) {
  server.registerResource(
    "Release brief pilot draft",
    "recoup://release-brief/draft",
    {
      mimeType: "text/markdown",
      description: "Read the test account's release brief draft directly.",
    },
    async (uri, extra) => {
      const context = extra as typeof extra & { http?: { authInfo?: McpAuthInfo } };
      const auth = (context.authInfo as McpAuthInfo | undefined) ?? context.http?.authInfo;
      const { content } = await readCodeModePilotBrief(auth);
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: content }] };
    },
  );
}
