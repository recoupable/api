import { z } from "zod";
import type { OAuthAccess } from "@/lib/oauth/resolveOAuthAccess";

const fixture = z.strictObject({
  accountId: z.uuid(),
  clientId: z.string().min(1).max(512),
  organizationId: z.uuid(),
  requestIds: z.array(z.uuid()).min(1).max(8),
  mode: z.enum(["review", "status"]),
});
export type CodeModeReviewProfile = z.infer<typeof fixture>;

/** A disposable organization and exact cases are server configuration, never tool arguments. */
export function getCodeModeReviewProfile(access?: OAuthAccess): CodeModeReviewProfile | undefined {
  const raw = process.env.RECOUP_MCP_CODE_PILOT_REVIEW;
  const environment = process.env.VERCEL_ENV;
  if (!raw || !access || access.selectedContext || !access.scopes.includes("mcp:tools")) return;
  if (
    environment !== "preview" &&
    (process.env.NODE_ENV === "production" || (environment && environment !== "development"))
  )
    return;
  try {
    const scope = fixture.parse(JSON.parse(raw));
    if (
      scope.accountId !== access.accountId ||
      scope.clientId !== access.clientId ||
      scope.organizationId === scope.accountId
    )
      return;
    return scope;
  } catch {
    return;
  }
}
