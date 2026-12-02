import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { createRecoupServerInfo } from "@/lib/mcp/createRecoupServerInfo";
import { validateMcpJsonBody } from "@/lib/mcp/validateMcpJsonBody";
import { isCodeModePilotAccount } from "@/lib/mcp/codeMode/isCodeModePilotAccount";
import { registerCodeModeBriefResource } from "@/lib/mcp/codeMode/registerCodeModeBriefResource";
import { registerCodeModeTools } from "@/lib/mcp/codeMode/registerCodeModeTools";
import { createCodeModeOperations } from "@/lib/mcp/codeMode/createCodeModeOperations";
import type { McpAuthInfo } from "@/lib/mcp/verifyApiKey";
import { setOAuthMcpHeaders } from "@/lib/mcp/oauth/setOAuthMcpHeaders";
import { checkFullOAuthRateLimit } from "@/lib/mcp/oauth/checkFullOAuthRateLimit";
import { createModernRecoupHandler } from "@/lib/mcp/skills/createModernRecoupHandler";
import { verifyOAuthBearer } from "@/lib/oauth/verifyOAuthBearer";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const runtime = "nodejs";

const version = "0.1.0";
let catalog: ReturnType<typeof createCodeModeOperations> | undefined;
const register = (server: McpServer) => {
  const operations = (catalog ??= createCodeModeOperations());
  registerCodeModeTools(server, operations);
  if (process.env.RECOUP_MCP_CODE_PILOT_BRIEF_PATH) registerCodeModeBriefResource(server);
};
const modern = createModernRecoupHandler(register, version);
const legacy = createMcpHandler(
  register,
  { serverInfo: createRecoupServerInfo(version) },
  { streamableHttpEndpoint: "/mcp/code" },
);

/** Serve the isolated read pilot without changing the existing installed MCP endpoint. */
async function handler(req: Request) {
  if (!process.env.RECOUP_MCP_CODE_PILOT_ACCOUNTS?.trim()) {
    return setOAuthMcpHeaders(new Response(null, { status: 404 }));
  }
  const token = /^Bearer +([^\s]+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  const access = token ? await verifyOAuthBearer(token).catch(() => undefined) : undefined;
  const auth: McpAuthInfo | undefined =
    token && access
      ? {
          token,
          scopes: access.scopes,
          clientId: access.clientId,
          expiresAt: access.expiresAt,
          extra: { accountId: access.accountId, oauth: access },
        }
      : undefined;
  if (auth && !isCodeModePilotAccount(auth)) {
    return setOAuthMcpHeaders(new Response(null, { status: 403 }));
  }

  const useModern =
    req.headers.has("Mcp-Method") ||
    (req.headers.get("MCP-Protocol-Version") ?? "") >= "2026-07-28";
  if (auth?.extra.oauth && req.method === "POST") {
    const parsed = await validateMcpJsonBody(req);
    if (parsed instanceof Response) return setOAuthMcpHeaders(parsed);
    const payload = parsed.body;
    if (
      typeof payload === "object" &&
      payload !== null &&
      "method" in payload &&
      payload.method === "tools/call"
    ) {
      try {
        await checkFullOAuthRateLimit("code_mode", auth.extra.oauth.accountId);
      } catch {
        return setOAuthMcpHeaders(new Response(null, { status: 429 }));
      }
    }
  }

  const response = await withMcpAuth(
    request => (useModern ? modern.fetch(request, { authInfo: auth }) : legacy(request)),
    async () => auth,
    {
      required: true,
      requiredScopes: ["mcp:tools"],
      resourceMetadataPath: "/.well-known/oauth-protected-resource/mcp",
    },
  )(req);
  return setOAuthMcpHeaders(response, process.env.OAUTH_ISSUER, ["mcp:tools"]);
}

/** Serve discovery and streaming requests for the pilot. */
export const GET = handler;
/** Serve JSON-RPC requests for the pilot. */
export const POST = handler;
/** Allow cross-origin MCP clients to send authorization headers. */
export async function OPTIONS() {
  return setOAuthMcpHeaders(new Response(null, { status: 204 }));
}
