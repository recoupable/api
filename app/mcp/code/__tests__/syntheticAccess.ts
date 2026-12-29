import { resolveOAuthAccess } from "@/lib/oauth/resolveOAuthAccess";

const resource = "http://127.0.0.1:3100/mcp";

/** Resolve synthetic records through the normal OAuth access validator without issuing tokens. */
export function syntheticAccess(
  accountId: string,
  clientId = "direct",
  grantId = "fixture-grant",
  aud = resource,
) {
  const identity = { accountId, clientId, grantId };
  return resolveOAuthAccess(
    {
      resource,
      accountExists: async () => true,
      provider: {
        AccessToken: {
          find: async () => ({ ...identity, aud, exp: 9999999999, scope: "mcp:tools" }),
        },
        Grant: { find: async () => ({ ...identity, getResourceScope: () => "mcp:tools" }) },
      },
      adapter: () => ({
        find: async () => ({ ...identity, extra: { context: "personal", scopes: ["mcp:tools"] } }),
      }),
    } as unknown as Parameters<typeof resolveOAuthAccess>[0],
    "synthetic",
  );
}
