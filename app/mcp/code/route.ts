import { setOAuthMcpHeaders } from "@/lib/mcp/oauth/setOAuthMcpHeaders";

export const runtime = "nodejs";

/** Keep disabled previews independent of the OAuth store and workspace services. */
async function handler(request: Request) {
  if (!process.env.RECOUP_MCP_CODE_PILOT_ACCOUNTS?.trim()) {
    return setOAuthMcpHeaders(new Response(null, { status: 404 }));
  }
  const { handleCodeModePilot } = await import("@/lib/mcp/codeMode/handleCodeModePilot");
  return handleCodeModePilot(request);
}

/** Serve discovery and streaming requests for the pilot. */
export const GET = handler;
/** Serve JSON-RPC requests for the pilot. */
export const POST = handler;
/** Allow cross-origin MCP clients to send authorization headers. */
export async function OPTIONS() {
  return setOAuthMcpHeaders(new Response(null, { status: 204 }));
}
