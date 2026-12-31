import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpAuthInfo } from "../verifyApiKey";
import { authorizeCodeModeConnection } from "./authorizeCodeModeConnection";
import { CodeModeError } from "./CodeModeError";
import { executeCodeMode, executeInput, readInput } from "./executeCodeMode";
import { getCodeModeDiscovery } from "./getCodeModeDiscovery";
import type { CodeModeReviewProfile } from "./getCodeModeReviewProfile";
import { searchCodeMode, searchSchema } from "./searchCodeMode";
import type { CodeModeOperations } from "./types";

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

function refusal(error: unknown, traceId: string): CallToolResult {
  const { detail } = error instanceof CodeModeError ? error : new CodeModeError("program_failed");
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ ...detail, traceId }) }],
  };
}

/** Publish exactly two tools with hints and schemas derived from this connection's effects. */
export function registerCodeModeTools(
  server: McpServer,
  catalog: CodeModeOperations,
  profile?: CodeModeReviewProfile,
) {
  const canReview = profile?.mode === "review";
  server.registerTool(
    "search",
    {
      description:
        "Browse accessible guides, or search operations and guides by query. Pass a cursor for the next page, an exact id for a schema and example, or skill and optional file for its contents. Retain revision for execute.",
      inputSchema: searchSchema,
      annotations: readOnly,
    },
    async (input, extra) => {
      const traceId = randomUUID();
      try {
        const auth = extra.authInfo as McpAuthInfo | undefined;
        if (!auth) throw new CodeModeError("denied");
        const scope = await authorizeCodeModeConnection(auth, profile, extra.signal);
        const discovery = await getCodeModeDiscovery(catalog, scope, auth);
        return await searchCodeMode(input, discovery, auth, scope.binding);
      } catch (error) {
        return refusal(error, traceId);
      }
    },
  );

  server.registerTool(
    "execute",
    {
      description: [
        "Run async (recoup, params) as the signed-in account. Use recoup.read(id,args). Pass data in params and resource IDs in args. Search by exact id for an example.",
        canReview &&
          "To save a needs_changes metadata review immediately, include revision and a stable run requestKey, and use recoup.act(id,args,{requestKey}) with a stable key per step.",
        profile &&
          "A requestKey or runId alone reads saved status. After a lost response, check status first and reopen each readbackRef independently. Resume only reads status.",
      ]
        .filter(Boolean)
        .join(" "),
      inputSchema: profile ? executeInput : readInput,
      annotations: { ...readOnly, readOnlyHint: !canReview },
    },
    async (input, extra) => {
      const traceId = randomUUID();
      try {
        const output = await executeCodeMode(input, extra, catalog, profile);
        const structuredContent = { ...output, traceId, truncated: false };
        return {
          content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
          structuredContent,
          ...("error" in output && output.error ? { isError: true } : {}),
        };
      } catch (error) {
        return refusal(error, traceId);
      }
    },
  );
}
