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

import { getCodeModeReviewProfile } from "./getCodeModeReviewProfile";
import { createReviewOperations } from "./createReviewOperations";
import { authorizeCodeModeConnection } from "./authorizeCodeModeConnection";

const version = "0.2.0";
let catalog: ReturnType<typeof createCodeModeOperations> | undefined;

/** Serve the opt-in pilot without changing the existing installed MCP endpoint. */
export async function handleCodeModePilot(req: Request) {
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

  const profile = getCodeModeReviewProfile(access);
  if (profile) {
    try {
      await authorizeCodeModeConnection(auth, profile, req.signal);
    } catch {
      return setOAuthMcpHeaders(new Response(null, { status: 403 }));
    }
  }
  // The base definitions are shared. Never cache a connection's case allowlist or write hints.
  const register = (server: McpServer) => {
    const base = (catalog ??= createCodeModeOperations());
    const operations = profile ? new Map([...base, ...createReviewOperations(profile)]) : base;
    registerCodeModeTools(server, operations, profile);
    if (process.env.RECOUP_MCP_CODE_PILOT_BRIEF_PATH) registerCodeModeBriefResource(server);
  };
  const response = await withMcpAuth(
    request =>
      useModern
        ? createModernRecoupHandler(register, version).fetch(request, { authInfo: auth })
        : createMcpHandler(
            register,
            { serverInfo: createRecoupServerInfo(version) },
            { streamableHttpEndpoint: "/mcp/code" },
          )(request),
    async () => auth,
    {
      required: true,
      requiredScopes: ["mcp:tools"],
      resourceMetadataPath: "/.well-known/oauth-protected-resource/mcp",
    },
  )(req);
  return setOAuthMcpHeaders(response, process.env.OAUTH_ISSUER, ["mcp:tools"]);
}
