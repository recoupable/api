import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, test, vi } from "vitest";
import { hashApiKey } from "../../lib/keys/hashApiKey.ts";
import { connectIngestionMcp } from "./connectIngestionMcp.mjs";
import { fixture } from "./fixture.mjs";
import { qualifyWorkbook } from "./qualifyWorkbook.ts";
import { requestIngestionHttp } from "./requestIngestionHttp.mjs";

// Keep the normal route, authentication, MCP registration, dispatch and worker. Replace
// external providers and unrelated MCP tools only. There is no failure switch in the API.
const ports = vi.hoisted(() => ({
  start: vi.fn(),
  set: vi.fn(),
  keys: vi.fn(),
  memberships: vi.fn(),
  rpc: vi.fn(),
  storage: {},
}));
vi.mock("workflow/api", () => ({ start: ports.start }));
vi.mock("ioredis", () => ({
  Redis: class {
    on() {}
    async connect() {}
    set = ports.set;
    disconnect() {}
  },
}));
vi.mock("@/lib/supabase/serverClient", () => ({
  default: { rpc: ports.rpc, storage: ports.storage },
}));
vi.mock("@/lib/supabase/account_api_keys/selectAccountApiKeys", () => ({
  selectAccountApiKeys: ports.keys,
}));
vi.mock("@/lib/supabase/account_organization_ids/getAccountOrganizations", () => ({
  getAccountOrganizations: ports.memberships,
}));
vi.mock("@/lib/privy/getOrCreateAccountIdByAuthToken", () => ({
  getOrCreateAccountIdByAuthToken: async () => {
    throw new Error("No Privy in local fixtures");
  },
}));
vi.mock("@/lib/oauth/verifyOAuthBearer", () => ({ verifyOAuthBearer: async () => undefined }));
vi.mock("@/lib/mcp/tools", async () => {
  const { registerIngestionTool } = await import(
    "../../lib/mcp/tools/ingestion/registerIngestionTool.ts"
  );
  return { registerAllTools: registerIngestionTool };
});
vi.mock("@/lib/mcp/extension/registerRecoupExtension", () => ({ registerRecoupExtension() {} }));
vi.mock("@/lib/mcp/skills/registerRecoupSkillsTool", () => ({ registerRecoupSkillsTool() {} }));
vi.mock("@/lib/mcp/skills/createModernRecoupHandler", () => ({ createModernRecoupHandler() {} }));
vi.mock("@/lib/mcp/oauth/registerOAuthTools", () => ({ registerOAuthTools() {} }));
vi.mock("@/lib/mcp/oauth/createOAuthToolServices", () => ({ createOAuthToolServices() {} }));
vi.mock("@/lib/mcp/oauth/registerFullOAuthTools", () => ({ registerFullOAuthTools() {} }));
vi.mock("@/lib/mcp/oauth/createFullOAuthToolServices", () => ({
  createFullOAuthToolServices() {},
}));

const socket = process.env.INGESTION_CATALOG_TEST_SOCKET;
const port = Number(process.env.INGESTION_CATALOG_TEST_PORT);
describe.runIf(socket && port)("local HTTP and MCP with disposable PostgreSQL", () => {
  const actor = randomUUID(),
    other = randomUUID(),
    organization = randomUUID(),
    otherOrg = randomUUID();
  const key = "recoup_sk_" + randomUUID(),
    outsider = "recoup_sk_" + randomUUID();
  const query = { organization_id: organization };
  const deployment = "local-synthetic";
  const objects = new Map();
  const leases = new Map();
  let leaseTime = 0;
  let server, member, nonmember, admin, gateway, http;

  // Public import summaries omit the full receipt. Check the persisted JSON in this fixture.
  async function storedCompletion(jobId) {
    const { rows } = await admin.query(
      "SELECT result FROM public.ingestion_imports WHERE organization_id=$1 AND job_id=$2",
      [organization, jobId],
    );
    assert.equal(rows.length, 1);
    return rows[0].result;
  }

  beforeAll(async () => {
    assert.match(socket, /^\/tmp\/recoup-ingestion-[A-Za-z0-9]+$/);
    assert.equal(process.env.PGUSER, "ingestion_fixture");
    vi.stubEnv("INGESTION_ENABLED", "true");
    vi.stubEnv("INGESTION_STORAGE_BUCKET", "local-synthetic");
    vi.stubEnv("INGESTION_REDIS_URL", "redis://127.0.0.1:1");
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("PRIVY_PROJECT_SECRET", "local-synthetic-secret");
    const accounts = new Map(
      [
        [key, actor],
        [outsider, other],
      ].map(([token, account]) => [hashApiKey(token, process.env.PRIVY_PROJECT_SECRET), account]),
    );
    ports.keys.mockImplementation(async ({ keyHash }) =>
      accounts.has(keyHash) ? [{ account: accounts.get(keyHash), expires_at: null }] : [],
    );
    const options = { host: socket, port, database: "postgres" };
    admin = new Client(options);
    gateway = new Client(options);
    await admin.connect();
    await gateway.connect();
    await gateway.query("SET ROLE service_role");
    await admin.query("INSERT INTO public.accounts(id) SELECT unnest($1::uuid[])", [
      [actor, other, organization, otherOrg],
    ]);
    await admin.query("INSERT INTO public.account_organization_ids VALUES ($1,$2), ($3,$4)", [
      actor,
      organization,
      other,
      otherOrg,
    ]);
    ports.memberships.mockImplementation(
      async ({ accountId, organizationId }) =>
        (
          await admin.query(
            "SELECT 1 FROM public.account_organization_ids WHERE account_id=$1 AND organization_id=$2",
            [accountId, organizationId],
          )
        ).rows,
    );
    ports.rpc.mockImplementation(async (name, p) => {
      try {
        assert.ok(["take_site_request", "ingestion_catalog_command"].includes(name));
        const response =
          name === "take_site_request"
            ? await gateway.query("SELECT public.take_site_request($1,$2) AS result", [
                p.p_key,
                p.p_limit,
              ])
            : await gateway.query(
                "SELECT public.ingestion_catalog_command($1,$2,$3,$4::jsonb) AS result",
                [p.p_actor, p.p_org, p.p_action, JSON.stringify(p.p_input)],
              );
        return { data: response.rows[0].result };
      } catch (error) {
        return { error };
      }
    });
    ports.storage.getBucket = async () => ({ data: { public: false, file_size_limit: 16777216 } });
    ports.storage.from = () => ({
      download: async path =>
        objects.has(path)
          ? { data: new Blob([objects.get(path)]) }
          : { error: { statusCode: "404" } },
      upload: async (path, bytes, options) => {
        assert.equal(options.upsert, false);
        if (objects.has(path)) return { error: { statusCode: "409" } };
        objects.set(path, Buffer.from(bytes));
        return {};
      },
    });
    ports.set.mockImplementation(async (name, value, ex, seconds, nx) => {
      assert.deepEqual([value, ex, seconds, nx], ["claimed", "EX", 600, "NX"]);
      if (leases.get(name) > leaseTime) return null;
      leases.set(name, leaseTime + seconds);
      return "OK";
    });
    const { serveLocalIngestion } = await import("./serveLocalIngestion.mjs");
    server = await serveLocalIngestion();
    http = args => requestIngestionHttp(server.origin, {}, args);
    member = await connectIngestionMcp(server.origin, {}, key, query);
    nonmember = await connectIngestionMcp(server.origin, {}, outsider, query);
  });
  afterAll(async () => {
    await Promise.allSettled([member?.close(), nonmember?.close()]);
    await server?.close();
    await gateway?.end();
    await admin?.end();
    vi.unstubAllEnvs();
  });

  test("ordinary accounts have separate organization views on both transports", async () => {
    const params = { ...query, action: "datasets", limit: 1 };
    await http({ params, statuses: [401] });
    await http({ params, key: outsider, statuses: [403] });
    await nonmember.expectUnavailable({ action: "datasets", limit: 1 });
    const list = await http({ params, key, statuses: [200] });
    assert.deepEqual(await member.read({ action: "datasets", limit: 1 }), list.body);
    assert.deepEqual(list.body.datasets, []);
    assert.deepEqual(
      (await nonmember.read({ action: "datasets", organization_id: otherOrg })).datasets,
      [],
    );
  });

  test("recovers the same import after a committed result loses its acknowledgement", async () => {
    const body = await fixture(organization, deployment + "-inventory-ready");
    const submit = async () => (await http({ key, body, statuses: [202] })).body;
    const first = await submit();
    assert.equal(first.status, "queued");
    assert.deepEqual(await submit(), first);
    assert.equal(ports.start.mock.calls.length, 1);
    const [worker, args] = ports.start.mock.calls[0];
    assert.deepEqual(args, [actor, organization, first.job_id]);
    const rpc = ports.rpc.getMockImplementation();
    ports.rpc.mockImplementation(async (name, params) => {
      const answer = await rpc(name, params);
      if (params.p_action === "complete" && !answer.error) {
        ports.rpc.mockImplementation(rpc);
        throw new Error("Lost acknowledgement after commit");
      }
      return answer;
    });
    await assert.rejects(worker(...args), /Lost acknowledgement after commit/);
    const params = { ...query, job_id: first.job_id };
    const queued = (await http({ key, params, statuses: [200] })).body;
    assert.equal(queued.status, "queued");
    assert.deepEqual(await member.read({ action: "read", job_id: first.job_id }), queued);
    await http({ key, params: { ...params, stage: "gold" }, statuses: [409] });
    const records = { action: "records", dataset_id: first.dataset_id, job_id: first.job_id };
    const committed = await member.read(records);
    const originalReceipt = await storedCompletion(first.job_id);
    assert.equal(committed.records.length, 2);
    await http({
      key: outsider,
      params: { ...params, organization_id: otherOrg },
      statuses: [404],
    });
    await nonmember.expectUnavailable({ ...records, organization_id: otherOrg });
    const snapshot = new Map(objects);
    leaseTime += 599;
    assert.deepEqual(await submit(), first);
    assert.equal(ports.start.mock.calls.length, 1);
    leaseTime += 1;
    ports.start.mockImplementation((fn, refs) => fn(...refs));
    const receipt = await qualifyWorkbook({
      state: "ready",
      deployment,
      organization,
      query,
      key,
      outsider,
      http,
      recoveryJob: first.job_id,
      readMcp: member.read,
      expectDenied: nonmember.expectUnavailable,
      expectUnavailable: member.expectUnavailable,
    });
    assert.equal(ports.start.mock.calls.length, 2);
    assert.deepEqual(receipt, originalReceipt);
    assert.deepEqual(await storedCompletion(first.job_id), receipt);
    assert.deepEqual(ports.start.mock.calls[1][1], args);
    assert.deepEqual(await member.read(records), committed);
    assert.equal(objects.size, snapshot.size + 1);
    for (const [path, bytes] of snapshot) assert.equal(objects.get(path), bytes);
    const marker = "organization/" + organization + "/" + first.job_id + "/result.json";
    const saved = objects.get(marker);
    assert.ok(saved);
    await worker(...args);
    assert.equal(objects.get(marker), saved);
    objects.set(marker, Buffer.from("{"));
    try {
      await assert.rejects(worker(...args), /Invalid ingestion completion/);
      await http({ key, params, statuses: [503] });
      await member.expectUnavailable({ action: "read", job_id: first.job_id });
    } finally {
      objects.set(marker, saved);
    }
    await http({
      key,
      body: { ...body, contract: { ...body.contract, version: "changed" } },
      statuses: [409],
    });
    assert.deepEqual(await member.read(records), committed);
  });

  test("keeps a held import unpublished across duplicate requests", async () => {
    ports.start.mockImplementation((fn, refs) => fn(...refs));
    const before = ports.start.mock.calls.length;
    const receipt = await qualifyWorkbook({
      state: "held",
      deployment,
      organization,
      query,
      key,
      outsider,
      http,
      readMcp: member.read,
      expectDenied: nonmember.expectUnavailable,
      expectUnavailable: member.expectUnavailable,
    });
    assert.equal(ports.start.mock.calls.length, before + 1);
    const result = await admin.query(
      `SELECT i.job_id, count(r.row_number)::int AS rows FROM public.ingestion_imports i
       LEFT JOIN public.ingestion_records r USING (organization_id, dataset_id, job_id)
       WHERE i.organization_id=$1 AND i.status='held' GROUP BY i.job_id`,
      [organization],
    );
    assert.equal(result.rows.length, 1);
    assert.deepEqual(await storedCompletion(result.rows[0].job_id), receipt);
    assert.equal(result.rows[0].rows, 0);
    assert.ok(
      !objects.has("organization/" + organization + "/" + result.rows[0].job_id + "/gold.json"),
    );
  });

  test("HTTP and MCP share the per-minute database counter for an actor and scope", async () => {
    const rateOrg = randomUUID();
    await admin.query("INSERT INTO public.accounts VALUES ($1)", [rateOrg]);
    await admin.query("INSERT INTO public.account_organization_ids VALUES ($1,$2)", [
      actor,
      rateOrg,
    ]);
    const params = { action: "datasets", organization_id: rateOrg };
    // Keep the counter's now() in one minute even across a wall-clock boundary.
    await gateway.query("BEGIN");
    try {
      for (let i = 0; i < 59; i++) await http({ params, key, statuses: [200] });
      assert.deepEqual((await member.read(params)).datasets, []);
      await http({ params, key, statuses: [429] });
      await member.expectUnavailable(params);
      await http({ params: { ...params, ...query }, key, statuses: [200] });
    } finally {
      await gateway.query("ROLLBACK");
    }
  });
});
