import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { verifyOAuthBearer } from "@/lib/oauth/verifyOAuthBearer";
import { createFullOAuthToolServices } from "../oauth/createFullOAuthToolServices";
import { registerFullOAuthTools } from "../oauth/registerFullOAuthTools";
import { readCodeModePilotBrief } from "./readCodeModePilotBrief";
import type { McpAuthInfo } from "../verifyApiKey";
import type { CodeModeExtra, CodeModeOperation, CodeModeOperations } from "./types";

const examples = new Map([
  ["select_catalogs", "async recoup => recoup.read('select_catalogs', {})"],
  [
    "read_music_release_track_observations",
    "async (recoup, params) => recoup.read('read_music_release_track_observations', {request_id: params.requestId, subject_id: params.subjectId})",
  ],
]);

/** Reuse the OAuth schema, grant revalidation and domain authorization of each qualified read. */
export function createCodeModeOperations(): CodeModeOperations {
  const operations = new Map<string, CodeModeOperation>();
  registerFullOAuthTools(
    {
      registerTool(
        id: string,
        config: {
          description?: string;
          inputSchema: z.ZodType;
          annotations?: { readOnlyHint?: boolean; openWorldHint?: boolean };
        },
        run: (args: Record<string, unknown>, extra: CodeModeExtra) => Promise<CallToolResult>,
      ) {
        const example = examples.get(id);
        if (!example) return;
        if (
          config.annotations?.readOnlyHint !== true ||
          config.annotations.openWorldHint !== false ||
          !(config.inputSchema instanceof z.ZodObject)
        ) {
          throw new Error("Invalid code mode pilot operation: " + id);
        }
        operations.set(id, {
          schema: config.inputSchema.strict(),
          description: config.description ?? id,
          example,
          async read(args, extra) {
            const result = await run(args, extra);
            const item = result.content[0];
            if (result.isError || result.content.length !== 1 || item?.type !== "text") {
              throw new Error("Operation unavailable");
            }
            const payload = JSON.parse(item.text) as unknown;
            if (
              typeof payload === "object" &&
              payload !== null &&
              "success" in payload &&
              payload.success === false
            ) {
              throw new Error("Operation unavailable");
            }
            return payload;
          },
        });
      },
    } as unknown as McpServer,
    verifyOAuthBearer,
    createFullOAuthToolServices(),
  );
  if (operations.size !== examples.size) throw new Error("Code mode pilot catalog is incomplete");
  if (process.env.RECOUP_MCP_CODE_PILOT_BRIEF_PATH) {
    operations.set("read_release_brief_draft", {
      description:
        "Read the UTF-8 release brief draft and saved revision from the signed-in pilot account.",
      schema: z.object({}).strict(),
      example: "async recoup => recoup.read('read_release_brief_draft', {})",
      read: async (_args, extra) =>
        readCodeModePilotBrief(extra.authInfo as McpAuthInfo | undefined),
    });
  }
  return operations;
}
