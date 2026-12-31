import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpAuthInfo } from "../verifyApiKey";
import { recoupSkillsToolSchema } from "./recoupSkillsToolSchema";

import { queryRecoupSkills } from "./queryRecoupSkills";

/** Make the signed-in catalog available in clients that discover connector tools. */
export function registerRecoupSkillsTool(server: McpServer) {
  server.registerTool(
    "recoup_skills",
    {
      title: "Recoup Skills",
      description:
        "Find and load Recoup workflows available to the connected account. Search by topic or list the catalog, then pass a matching skill name to load its instructions before running the workflow. Use file to load a supporting file referenced by those instructions.",
      inputSchema: recoupSkillsToolSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args, extra): Promise<CallToolResult> =>
      queryRecoupSkills(args, extra.authInfo as McpAuthInfo | undefined),
  );
}
