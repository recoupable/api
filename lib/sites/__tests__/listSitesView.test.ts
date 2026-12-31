import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GET } from "@/app/api/sites/route";
import { GET as GET_ONE } from "@/app/api/sites/[id]/route";
import { registerAllSitesTools } from "@/lib/mcp/tools/sites";
const m = vi.hoisted(() => ({
  full: vi.fn(),
  short: vi.fn(),
  one: vi.fn(),
  access: vi.fn(),
  signedIn: vi.fn(),
}));
vi.mock("@/lib/supabase/serverClient", () => ({ default: {} }));
vi.mock("@/lib/stripe/client", () => ({ default: {} }));
vi.mock("@/lib/emails/client", () => ({ getResendClient: vi.fn() }));
vi.mock("@/lib/auth/validateAuthContext", () => ({
  validateAuthContext: vi.fn(async () =>
    m.signedIn()
      ? { accountId: "22222222-2222-4222-8222-222222222222" }
      : NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
  ),
}));
vi.mock("@/lib/mcp/resolveAccountId", () => ({
  resolveAccountId: vi.fn(async () => ({
    accountId: m.signedIn() ? "22222222-2222-4222-8222-222222222222" : null,
  })),
}));
vi.mock("@/lib/organizations/validateOrganizationAccess", () => ({
  validateOrganizationAccess: m.access,
}));
vi.mock("@/lib/supabase/sites/selectSites", () => ({ selectSites: m.full }));
vi.mock("@/lib/supabase/sites/selectSite", () => ({ selectSite: m.one }));
vi.mock("@/lib/supabase/sites/selectSiteSummaries", () => ({ selectSiteSummaries: m.short }));
const account = "22222222-2222-4222-8222-222222222222";
const org = "33333333-3333-4333-8333-333333333333";
const artist = "44444444-4444-4444-8444-444444444444";
const get = (query = "") => GET(new NextRequest(`https://api.test/api/sites${query}`));
async function withMcp(run: (client: Client) => Promise<void>) {
  const server = new McpServer({ name: "sites-test", version: "1" });
  registerAllSitesTools(server);
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}
beforeEach(() => {
  vi.clearAllMocks();
  m.full.mockResolvedValue([{ id: "full" }]);
  m.short.mockResolvedValue([{ id: "short" }]);
  m.access.mockResolvedValue(true);
  m.signedIn.mockReturnValue(true);
});
/** Lists over one transport. A refusal gives the HTTP status, or "error" over MCP. */
async function list(transport: string, args: Record<string, string>) {
  if (transport === "HTTP") {
    const response = await get(`?${new URLSearchParams(args)}`);
    return response.status === 200 ? response.text() : response.status;
  }
  let text = "error";
  await withMcp(async client => {
    const result = await client.callTool({ name: "list_sites", arguments: args });
    if (!result.isError) [{ text }] = result.content as { text: string }[];
  });
  return text;
}
describe.each(["HTTP", "MCP"])("%s", transport => {
  it("returns full sites when no view is requested", async () => {
    expect(await list(transport, { artistId: artist })).toBe('{"sites":[{"id":"full"}]}');
    expect(m.full).toHaveBeenCalledExactlyOnceWith(account, artist);
    expect(m.short).not.toHaveBeenCalled();
  });
  it("returns summaries for the same workspace and artist when asked", async () => {
    const args = { view: "summary", organizationId: org, artistId: artist };
    expect(await list(transport, args)).toBe('{"sites":[{"id":"short"}]}');
    expect(m.short).toHaveBeenCalledExactlyOnceWith(org, artist);
    expect(m.full).not.toHaveBeenCalled();
  });
  const refused = (status: number) => (transport === "HTTP" ? status : "error");
  it.each([{}, { view: "summary" }])("refuses the same callers with %o", async view => {
    m.access.mockResolvedValue(false);
    expect(await list(transport, { ...view, organizationId: org })).toBe(refused(403));
    m.signedIn.mockReturnValue(false);
    expect(await list(transport, view)).toBe(refused(401));
    expect(m.full).not.toHaveBeenCalled();
    expect(m.short).not.toHaveBeenCalled();
  });
  it.each([{ view: "" }, { view: "full" }, { views: "summary" }])("rejects %o", async args => {
    expect(await list(transport, args)).toBe(refused(400));
    expect(m.full).not.toHaveBeenCalled();
    expect(m.short).not.toHaveBeenCalled();
  });
});
it("opens a listed site with its full draft and published copies", async () => {
  const design = {
    headline: "Hello",
    experience: { html: "<main></main>", css: "", javascript: "" },
  };
  const site = {
    id: org,
    owner_id: account,
    draft: { design },
    published: { design },
    revision: 2,
  };
  m.short.mockResolvedValue([{ id: site.id }]);
  m.one.mockResolvedValue(site);
  const [{ id }] = (await (await get("?view=summary")).json()).sites;
  const response = await GET_ONE(new NextRequest(`https://api.test/api/sites/${id}`), {
    params: Promise.resolve({ id }),
  });
  expect(await response.json()).toEqual({ site });
  await withMcp(async client => {
    const result = await client.callTool({ name: "get_site", arguments: { id } });
    const [{ text }] = result.content as { text: string }[];
    expect(JSON.parse(text)).toEqual({ site });
  });
  expect(m.one.mock.calls).toEqual([[id], [id]]);
});
it("tells MCP callers what the default returns and how to read one full site", async () => {
  await withMcp(async client => {
    const tool = (await client.listTools()).tools.find(t => t.name === "list_sites");
    expect(tool?.description).toMatch(/default.*full.*view "summary".*get_site/i);
    expect(tool?.inputSchema.required ?? []).toEqual([]);
    expect(tool?.inputSchema.properties?.view).toMatchObject({ const: "summary" });
  });
});
