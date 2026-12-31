import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { syntheticAccess } from "@/app/mcp/code/__tests__/syntheticAccess";
import { POST } from "@/app/mcp/code/route";
import { authorizeContextOwner } from "@/lib/context/authorizeContextOwner";
import { processReleaseCaseOperation } from "@/lib/context/processReleaseCaseOperation";
import { stepReceipt } from "@/lib/mcp/codeMode/codeModeReceipts";
import { callContextRpc } from "@/lib/supabase/context_requests/callContextRpc";
import { withReviewDatabase } from "./withReviewDatabase";

const leaves = vi.hoisted(() => ({
  rpc: vi.fn(),
  verify: vi.fn(),
  membership: vi.fn(),
}));
// Inject a deterministic token lookup. Concurrent requests still use resolveOAuthAccess.
vi.mock("@/lib/oauth/verifyOAuthBearer", () => ({ verifyOAuthBearer: leaves.verify }));
vi.mock("@/lib/supabase/serverClient", () => ({ default: { rpc: leaves.rpc } }));
vi.mock("@/lib/supabase/account_organization_ids/getAccountOrganizations", () => ({
  getAccountOrganizations: leaves.membership,
}));
// Personal OAuth grants cannot select a different account.
vi.mock("@/lib/organizations/canAccessAccount", () => ({ canAccessAccount: async () => false }));
vi.mock("@/lib/organizations/isRecoupAdmin", () => ({ isRecoupAdmin: async () => false }));
vi.mock("@/lib/mcp/oauth/checkFullOAuthRateLimit", () => ({
  checkFullOAuthRateLimit: async () => {},
}));
vi.mock("@/lib/mcp/codeMode/createCodeModeOperations", () => ({
  createCodeModeOperations: () => new Map(),
}));
vi.mock("@modelcontextprotocol/server/ext/skills/node", async () => {
  const { memorySkillFiles } = await import("@modelcontextprotocol/server/ext/skills");
  return {
    nodeSkillFiles: () =>
      memorySkillFiles({
        "release-check/SKILL.md":
          "---\nname: release-check\ndescription: Review release metadata\n---\nTest.\n",
      }),
  };
});

const endpoint = new URL("http://127.0.0.1:3100/mcp/code");
const writeId = "record_music_release_case_review";
const effectRpc = "review_mcp_code_release_case";
const clients: Client[] = [];
const note = "Artist's credit — check `track 1`.\nKeep punctuation.";
const source = `async (r,p) => r.act('record_music_release_case_review', {
  request_id:p.request_id, fingerprint:p.fingerprint, decision:'needs_changes', note:p.note
}, {requestKey:'review-1'})`;
const ledger = z.object({ steps: z.array(stepReceipt) });
const execution = z.object({
  state: z.string(),
  runId: z.uuid(),
  value: z.unknown(),
  error: z.object({ code: z.string() }).optional(),
});

async function connect(token = "synthetic") {
  const client = new Client({ name: "local review fixture", version: "1" });
  clients.push(client);
  let dropNext = false;
  await client.connect(
    new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: "Bearer " + token } },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const response = await POST(request);
        if (response.status === 403) throw new Error("Local fixture access denied (403)");
        if (dropNext) {
          dropNext = false;
          await response.arrayBuffer();
          throw new Error("Synthetic response loss");
        }
        return response;
      },
    }),
  );
  const execute = async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: "execute", arguments: args });
    return z
      .object({
        structuredContent: z.record(z.string(), z.unknown()).optional(),
        content: z.array(z.unknown()),
        isError: z.boolean().optional(),
      })
      .parse(result);
  };
  return {
    client,
    execute,
    drop: () => {
      dropNext = true;
    },
  };
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.close()));
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("joins both SDK calls to the local receipt and Context transactions with no live login", async () => {
  await withReviewDatabase(async (db, admin, rpc) => {
    const { actor, owner, request, fingerprint } = db;
    const profile = {
      accountId: actor,
      clientId: "direct",
      organizationId: owner,
      requestIds: [request, db.second_request],
      mode: "review",
    };
    vi.stubEnv("OAUTH_ISSUER", "http://127.0.0.1:3100/api/oauth");
    vi.stubEnv("OAUTH_ENABLED", "true");
    vi.stubEnv("VERCEL_ENV", "development");
    vi.stubEnv("RECOUP_MCP_CODE_PILOT_ACCOUNTS", actor);
    vi.stubEnv("RECOUP_MCP_CODE_PILOT_REVIEW", JSON.stringify(profile));
    leaves.verify.mockImplementation(async (token: string) => {
      if (token === "synthetic" || token === "refreshed") return syntheticAccess(actor);
      if (token === "wrong") return syntheticAccess(db.coworker);
      if (token === "different") return syntheticAccess(actor, "direct", "different-grant");
      return undefined;
    });
    leaves.membership.mockImplementation(
      async ({ accountId, organizationId }) =>
        (
          await admin.query(
            "select organization_id from public.account_organization_ids where account_id=$1 and organization_id=$2",
            [accountId, organizationId],
          )
        ).rows,
    );
    let lose: string | undefined;
    const dispatched = () => leaves.rpc.mock.calls.filter(([name]) => name === effectRpc).length;
    leaves.rpc.mockImplementation(async (name, args) => {
      const result = await rpc(name, args);
      if (name === lose && !result.error) {
        lose = undefined;
        throw new Error("Synthetic reply lost after transaction commit");
      }
      return result;
    });
    const count = async () =>
      Number(
        (
          await admin.query(
            "select count(*) from public.context_release_case_reviews where owner_id=$1",
            [owner],
          )
        ).rows[0].count,
      );
    const directRead = async (id: string) => {
      await authorizeContextOwner(actor, owner);
      return processReleaseCaseOperation(
        actor,
        owner,
        {
          action: "read_release_case_review",
          organization_id: owner,
          review_id: id,
        },
        callContextRpc,
      );
    };
    const first = await connect();
    expect((await first.client.listTools()).tools.map(tool => tool.name).sort()).toEqual([
      "execute",
      "search",
    ]);
    const found = await first.client.callTool({ name: "search", arguments: { id: writeId } });
    const { revision } = z.object({ revision: z.string() }).parse(found.structuredContent);
    const listed = await first.execute({
      source: "async r => r.read('list_music_release_cases',{})",
      revision,
    });
    expect(listed.structuredContent?.value).toEqual({
      cases: expect.arrayContaining([
        { request_id: request, status: "partial" },
        { request_id: db.second_request, status: "partial" },
      ]),
    });
    expect(JSON.stringify(listed)).not.toContain(db.other_request);
    const cases = await first.execute({
      source: `async (r,p) => [
        await r.read('read_music_release_case',{request_id:p.one}),
        await r.read('read_music_release_case',{request_id:p.two})
      ]`,
      params: { one: request, two: db.second_request },
      revision,
    });
    expect(cases.structuredContent?.value).toMatchObject([
      {
        request_id: request,
        actor_id: actor,
        organization_id: owner,
        fingerprint,
        reviewable: true,
      },
      { request_id: db.second_request, fingerprint: db.second_fingerprint, reviewable: true },
    ]);
    const outside = await first.execute({
      source: "async (r,p) => r.read('read_music_release_case',{request_id:p.id})",
      params: { id: db.other_request },
      revision,
    });
    expect(outside.isError).toBe(true);
    await expect(authorizeContextOwner(db.outside_actor, owner)).rejects.toThrow();
    const params = { request_id: request, fingerprint, note };
    const input = { requestKey: "run-1", source, params, revision };
    const second = await connect("refreshed");
    expect(await count()).toBe(0);
    const raced = await Promise.all([first.execute(input), second.execute(input)]);
    const runs = raced.map(result => execution.parse(result.structuredContent));
    expect(runs[0].runId).toEqual(runs[1].runId);
    expect(runs.map(run => run.state)).toContain("complete");
    const receipt = stepReceipt.parse(
      runs.find(run => stepReceipt.safeParse(run.value).success)?.value,
    );
    expect(dispatched()).toBe(1);
    expect(await count()).toBe(1);
    const expected = {
      id: receipt.readbackRef,
      actor_id: actor,
      note,
      state: "saved",
      decision: "needs_changes",
      stale: false,
    };
    expect(await directRead(receipt.readbackRef)).toMatchObject({
      ...expected,
      snapshot: { request_id: request, fingerprint },
    });
    const reopen = async (id: string) =>
      second.execute({
        source: "async (r,p) => r.read('read_music_release_case_review',{review_id:p.id})",
        params: { id },
      });
    expect((await reopen(receipt.readbackRef)).structuredContent?.value).toEqual({
      ...expected,
      request_id: request,
      organization_id: owner,
      fingerprint,
    });

    const runId = runs[0].runId;
    const stored = await admin.query(
      "select id, owner_id, actor_id, request_id, decision, note, fingerprint from public.context_release_case_reviews where id=$1",
      [receipt.readbackRef],
    );
    expect(stored.rows).toEqual([
      {
        id: receipt.readbackRef,
        owner_id: owner,
        actor_id: actor,
        request_id: request,
        decision: "needs_changes",
        note,
        fingerprint,
      },
    ]);
    for (const lookup of [
      { runId },
      { runId, resume: true },
      { requestKey: input.requestKey },
      { ...input, params: { note, fingerprint, request_id: request } },
    ]) {
      expect((await second.execute(lookup)).structuredContent).toMatchObject({
        runId,
        state: "complete",
        value: { steps: [receipt] },
      });
    }
    const conflict = await second.execute({ ...input, params: { ...params, note: "different" } });
    expect(conflict.isError).toBe(true);
    expect(JSON.stringify(conflict)).toContain("conflict");
    expect((await (await connect("different")).execute({ runId })).isError).toBe(true);
    await expect(connect("wrong")).rejects.toThrow();
    expect(dispatched()).toBe(1);
    expect(await count()).toBe(1);

    // Use two real cases. The first client receives neither the program result nor the run ID.
    const both = {
      requestKey: "interrupted",
      revision,
      params: { ...params, other: db.second_request, otherFingerprint: db.second_fingerprint },
      source: `async (r,p) => {
        const review = (id,fp,key) => r.act("record_music_release_case_review",
          {request_id:id,fingerprint:fp,decision:"needs_changes",note:p.note},{requestKey:key});
        await review(p.request_id,p.fingerprint,"one");
        await review(p.other,p.otherFingerprint,"two");
        throw new Error("stop after two saves");
      }`,
    };
    first.drop();
    await expect(first.execute(both)).rejects.toThrow(/Synthetic response loss/);
    const fresh = await connect("refreshed");
    const recovered = execution.parse(
      (await fresh.execute({ requestKey: both.requestKey })).structuredContent,
    );
    expect(recovered.state).toBe("failed");
    const { steps } = ledger.parse(recovered.value);
    expect(steps).toHaveLength(2);
    for (const [i, step] of steps.entries()) {
      const id = [request, db.second_request][i];
      expect(await directRead(step.readbackRef)).toMatchObject({
        actor_id: actor,
        note,
        snapshot: { request_id: id },
      });
      expect((await reopen(step.readbackRef)).structuredContent?.value).toMatchObject({
        id: step.readbackRef,
        request_id: id,
        note,
      });
    }
    const prior = dispatched();
    await Promise.all([
      fresh.execute(both),
      second.execute({ runId: recovered.runId, resume: true }),
    ]);
    expect(dispatched()).toBe(prior);
    expect(await count()).toBe(3);

    for (const [i, method] of ["admit_mcp_code_run", effectRpc, "finish_mcp_code_run"].entries()) {
      lose = method;
      const requestKey = "lost-" + i;
      const started = await fresh.execute({ ...input, requestKey });
      expect(started.isError).toBe(true);
      expect(lose).toBeUndefined();
      const seen = dispatched();
      const status = execution.parse((await second.execute({ requestKey })).structuredContent);
      expect(status.state).toBe(["running", "unknown_outcome", "complete"][i]);
      expect(ledger.parse(status.value).steps).toHaveLength(i ? 1 : 0);
      if (i === 0) {
        await admin.query(
          "update public.mcp_code_runs set lease_expires_at=clock_timestamp()-interval '1 second' where id=$1",
          [status.runId],
        );
        expect(
          (await fresh.execute({ runId: status.runId, resume: true })).structuredContent,
        ).toMatchObject({ state: "unknown_outcome", error: { retry: "reconcile" } });
      }
      await second.execute({ ...input, requestKey });
      expect(dispatched()).toBe(seen);
    }
    expect(await count()).toBe(5);

    // A same-key repeat inside a run returns its first receipt. A changed note conflicts.
    const changedStep = await fresh.execute({
      requestKey: "changed-step",
      revision,
      params,
      source: `async (r,p) => {
        const save = note => r.act("record_music_release_case_review",
          {...p,note,decision:"needs_changes"},{requestKey:"stable"});
        const first = await save(p.note);
        const duplicate = await save(p.note);
        if (first.readbackRef !== duplicate.readbackRef) throw new Error("repeat changed receipt");
        await save("different");
      }`,
    });
    expect(changedStep.structuredContent).toMatchObject({
      state: "failed",
      error: { code: "conflict" },
    });
    expect(ledger.parse(changedStep.structuredContent?.value).steps).toHaveLength(1);
    expect(await count()).toBe(6);
    // Compare the direct API path with the narrow MCP action, including stale and missing evidence.
    const direct = async (digest: string, key: string) => {
      await authorizeContextOwner(actor, owner);
      return processReleaseCaseOperation(
        actor,
        owner,
        {
          action: "review_release_case",
          organization_id: owner,
          request_id: request,
          fingerprint: digest,
          decision: "needs_changes",
          note,
          idempotency_key: key,
        },
        callContextRpc,
      );
    };
    expect(await direct(fingerprint, "direct")).toMatchObject({
      actor_id: actor,
      note,
      decision: "needs_changes",
      state: "saved",
    });
    expect(await count()).toBe(7);
    await admin.query("update public.context_documents set revision=revision+1 where owner_id=$1", [
      owner,
    ]);
    await expect(direct(fingerprint, "direct-stale")).rejects.toThrow();
    expect(
      (await second.execute({ ...input, requestKey: "stale" })).structuredContent,
    ).toMatchObject({ state: "failed", error: { code: "stale" } });
    await admin.query("delete from public.context_release_track_slots where owner_id=$1", [owner]);
    const incomplete = await second.execute({
      source: "async (r,p) => r.read('read_music_release_case',{request_id:p.id})",
      params: { id: request },
    });
    const current = z
      .object({ reviewable: z.literal(false), fingerprint: z.string() })
      .parse(incomplete.structuredContent?.value);
    await expect(direct(current.fingerprint, "direct-incomplete")).rejects.toThrow();
    const refused = await second.execute({
      ...input,
      requestKey: "incomplete",
      params: { ...params, fingerprint: current.fingerprint },
    });
    expect(refused.structuredContent).toMatchObject({
      state: "failed",
      error: { code: "invalid" },
    });
    expect(await count()).toBe(7);

    vi.stubEnv("RECOUP_MCP_CODE_PILOT_REVIEW", JSON.stringify({ ...profile, mode: "status" }));
    expect((await second.execute({ runId })).structuredContent).toMatchObject({
      runId,
      value: { steps: [receipt] },
    });
    expect((await second.execute({ ...input, requestKey: "disabled" })).isError).toBe(true);
    await admin.query(
      "select public.withdraw_context_source($1, id) from public.context_sources where owner_id=$1 and source_url like '%AAAA'",
      [owner],
    );
    expect(await directRead(receipt.readbackRef)).toMatchObject({
      state: "unavailable",
      note: null,
      snapshot: null,
    });
    expect((await reopen(receipt.readbackRef)).isError).toBe(true);
    expect((await second.execute({ runId })).isError).toBe(true);
    await admin.query(
      "delete from public.account_organization_ids where account_id=$1 and organization_id=$2",
      [actor, owner],
    );
    await expect(directRead(receipt.readbackRef)).rejects.toThrow();
    await expect(second.execute({ runId })).rejects.toThrow(/403/);
    expect(await count()).toBe(7);
  });
});
