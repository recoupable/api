import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { syntheticAccess } from "./syntheticAccess";
import { POST } from "../route";

const fixture = vi.hoisted(() => ({
  rpc: vi.fn(),
  verify: vi.fn(),
  membership: vi.fn(),
  limiter: vi.fn(),
}));
vi.mock("@/lib/oauth/getOAuthRuntime", () => ({
  getOAuthRuntime: () => ({ verifyAccess: fixture.verify }),
}));
vi.mock("@/lib/supabase/serverClient", () => ({ default: { rpc: fixture.rpc } }));
vi.mock("@/lib/supabase/account_organization_ids/getAccountOrganizations", () => ({
  getAccountOrganizations: fixture.membership,
}));
vi.mock("@/lib/mcp/oauth/checkFullOAuthRateLimit", () => ({
  checkFullOAuthRateLimit: fixture.limiter,
}));
vi.mock("@/lib/mcp/codeMode/createCodeModeOperations", () => ({
  createCodeModeOperations: () => new Map(),
}));
// Personal OAuth grants cannot select a different account.
vi.mock("@/lib/organizations/canAccessAccount", () => ({ canAccessAccount: async () => false }));
vi.mock("@/lib/organizations/isRecoupAdmin", () => ({ isRecoupAdmin: async () => false }));
vi.mock("@modelcontextprotocol/server/ext/skills/node", async () => {
  const { memorySkillFiles } = await import("@modelcontextprotocol/server/ext/skills");
  return {
    nodeSkillFiles: () =>
      memorySkillFiles({
        "release-check/SKILL.md":
          "---\nname: release-check\ndescription: Review release metadata\n---\nSynthetic instructions.\n",
        "release-check/references/check.md": "Synthetic supporting file.\n",
        "recoup-internal-hidden/SKILL.md":
          "---\nname: recoup-internal-hidden\ndescription: Private fixture\n---\nHidden\n",
      }),
  };
});

const endpoint = "http://127.0.0.1:3100/mcp/code";
const resource = "http://127.0.0.1:3100/mcp";
const actor = "10101010-0000-4000-8000-000000000001";
const owner = "10101010-0000-4000-8000-000000000002";
const request = "10101010-0000-4000-8000-000000000003";
const other = "10101010-0000-4000-8000-000000000004";
const runId = "10101010-0000-4000-8000-000000000005";
const lease = "10101010-0000-4000-8000-000000000006";
const step = {
  stepId: "10101010-0000-4000-8000-000000000007",
  state: "saved",
  receiptRef: "10101010-0000-4000-8000-000000000008",
  readbackRef: "10101010-0000-4000-8000-000000000009",
};
const fingerprint = "c".repeat(64);
const review = "record_music_release_case_review";
const note = "Check track 2 — title contains `mix`.\nKeep punctuation.";
const source = `async (recoup, params) => {
  const current = await recoup.read("read_music_release_case", {request_id:params.request_id});
  if (!current.reviewable) throw new Error("not ready");
  return recoup.act("record_music_release_case_review", {
    request_id:current.request_id, fingerprint:current.fingerprint, decision:"needs_changes", note:params.note
  }, {requestKey:"review-1"});
}`;
const requestKey = "run-1";
const params = { request_id: request, note };
const enrollment = {
  accountId: actor,
  clientId: "direct",
  organizationId: owner,
  requestIds: [request],
  mode: "review",
};
const release = {
  contract_version: "release-case-v1",
  operation: "release_metadata_reconciliation",
  request_id: request,
  fingerprint,
  reviewable: true,
  title: "Synthetic release",
  track_page: { state: "ready", hasMore: false },
  evidence_manifest: [{ internal: "never-return" }],
};
const run = { runId, state: "completed", steps: [step] };
const held = { runId, state: "running", steps: [], lease };
const reopened = {
  id: step.readbackRef,
  state: "saved",
  actor_id: actor,
  decision: "needs_changes",
  stale: false,
  note,
  snapshot: release,
};
const admit = "admit_mcp_code_run";
const status = "read_mcp_code_run";
const dispatch = "review_mcp_code_release_case";
const finish = "finish_mcp_code_run";
const readReview = "read_context_release_case_review";
const readCase = "read_context_release_case";
const answer = (data: unknown) => ({ data, error: null });
const refusal = (code: string) => ({ data: null, error: { code, message: "never-return" } });
const calls = (name: string) =>
  fixture.rpc.mock.calls.filter(([method]) => method === name).map(([, args]) => args);

function verify(accountId = actor, clientId = "direct", grantId = "fixture-grant", aud = resource) {
  return syntheticAccess(accountId, clientId, grantId, aud);
}

function modern(method: string, input: Record<string, unknown> = {}, token = "synthetic") {
  return POST(
    new Request(endpoint, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "Mcp-Method": method,
        ...(typeof input.name === "string" ? { "Mcp-Name": input.name } : {}),
        "MCP-Protocol-Version": "2026-07-28",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...input,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "synthetic", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );
}

async function call(name: string, args: Record<string, unknown>) {
  const response = await modern("tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.error).toBeUndefined();
  expect(JSON.stringify(body)).not.toMatch(new RegExp(lease + "|never-return|fixture-grant"));
  return body.result;
}

async function discover() {
  const result = await call("search", { id: review });
  expect(result.structuredContent.items).toMatchObject([{ id: review, effect: "write" }]);
  return result.structuredContent.revision as string;
}

beforeEach(() => {
  vi.stubEnv("OAUTH_ISSUER", "http://127.0.0.1:3100/api/oauth");
  vi.stubEnv("OAUTH_ENABLED", "true");
  vi.stubEnv("VERCEL_ENV", "development");
  vi.stubEnv("RECOUP_MCP_CODE_PILOT_ACCOUNTS", actor);
  vi.stubEnv("RECOUP_MCP_CODE_PILOT_REVIEW", JSON.stringify(enrollment));
  fixture.verify.mockImplementation((token: string) =>
    token === "synthetic" ? verify() : undefined,
  );
  fixture.membership.mockResolvedValue([{ organization_id: owner }]);
  fixture.limiter.mockResolvedValue(undefined);
  fixture.rpc.mockImplementation(async (name, args) => {
    if (name === admit) return answer(held);
    if (name === dispatch) return answer(step);
    if (name === readCase) return answer(release);
    if (name === readReview) return answer(reopened);
    if (name === status) return answer(run);
    if (name === finish) return answer({ ...run, state: args.p_state });
    throw new Error("Unexpected RPC");
  });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("signed-in direct review, synthetic OAuth and storage leaves", () => {
  it("discovers mixed results, saves one metadata review and independently reopens its ID", async () => {
    const list = (await (await modern("tools/list")).json()).result.tools;
    expect(list.map((tool: { name: string }) => tool.name).sort()).toEqual(["execute", "search"]);
    expect(
      list.find((tool: { name: string }) => tool.name === "execute").annotations,
    ).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    });
    const found = await call("search", { query: "release" });
    expect(found.structuredContent.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: review, effect: "write" }),
        { skill: "release-check", summary: "Review release metadata" },
      ]),
    );
    expect(JSON.stringify(found)).not.toMatch(/Synthetic instructions|internal-hidden/);
    const revision = await discover();
    const result = await call("execute", { requestKey, source, params, revision });
    expect(result.structuredContent).toMatchObject({ runId, state: "complete", value: step });
    expect(calls(admit)).toEqual([
      {
        p_actor: actor,
        p_owner: owner,
        p_request_key: requestKey,
        p_binding: expect.stringMatching(/^[0-9a-f]{64}$/),
        p_digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);
    expect(calls(dispatch)).toEqual([
      {
        p_actor: actor,
        p_owner: owner,
        p_binding: calls(admit)[0].p_binding,
        p_run_id: runId,
        p_lease: lease,
        p_request: request,
        p_step_key: "review-1",
        p_fingerprint: fingerprint,
        p_note: note,
      },
    ]);
    expect(calls(finish)[0]).toMatchObject({ p_run_id: runId, p_state: "completed" });
    const check = await call("execute", {
      source: "async (r,p) => r.read('read_music_release_case_review',{review_id:p.id})",
      params: { id: step.readbackRef },
      revision,
    });
    expect(check.structuredContent.value).toEqual({
      id: step.readbackRef,
      actor_id: actor,
      organization_id: owner,
      request_id: request,
      decision: "needs_changes",
      state: "saved",
      stale: false,
      note,
      fingerprint,
    });
    expect(calls(readReview).at(-1)).toEqual({
      p_actor: actor,
      p_owner: owner,
      p_review: step.readbackRef,
    });
    expect(calls(dispatch)).toHaveLength(1);
  });

  it("runs the same two tools through the legacy SDK without guide activation", async () => {
    const client = new Client({ name: "direct fixture", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
      fetch: async (input, init) => POST(new Request(input, init)),
      requestInit: { headers: { Authorization: "Bearer synthetic" } },
    });
    try {
      await client.connect(transport);
      const listed = (await client.listTools()).tools;
      expect(listed.map(tool => tool.name).sort()).toEqual(["execute", "search"]);
      const found = await client.callTool({ name: "search", arguments: { id: review } });
      const { revision } = z.object({ revision: z.string() }).parse(found.structuredContent);
      expect(revision).toEqual(expect.any(String));
      const outcome = await client.callTool({
        name: "execute",
        arguments: { source, params, requestKey, revision },
      });
      expect(outcome.structuredContent).toMatchObject({ runId, state: "complete", value: step });
      expect(calls(dispatch)).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("keeps the existing OAuth audience, rejects wrong and selected accounts, and scopes discovery to the client", async () => {
    const missing = await modern("tools/list", {}, "invalid");
    expect(missing.status).toBe(401);
    expect(missing.headers.get("WWW-Authenticate")).toContain(
      '/.well-known/oauth-protected-resource/mcp"',
    );
    fixture.verify.mockResolvedValue(await verify(other));
    expect((await modern("tools/list")).status).toBe(403);
    fixture.verify.mockResolvedValue({
      ...(await verify()),
      selectedContext: { kind: "organization", organizationId: owner },
    });
    expect((await modern("tools/list")).status).toBe(403);
    fixture.verify.mockResolvedValue(
      await verify(actor, "direct", "grant", "https://other.invalid/mcp"),
    );
    expect((await modern("tools/list")).status).toBe(401);
    fixture.verify.mockResolvedValue(await verify(actor, "unrelated-client"));
    const excluded = await call("search", { id: review });
    expect(excluded.structuredContent.items).toEqual([]);
    const guessed = await call("execute", {
      source,
      requestKey,
      revision: excluded.structuredContent.revision,
      params,
    });
    expect(guessed.isError).toBe(true);
    expect(fixture.rpc).not.toHaveBeenCalled();
  });

  it("never enables actions by production settings, a malformed fixture, or a nonmatching account", async () => {
    for (const [env, profile] of [
      ["production", JSON.stringify(enrollment)],
      ["development", "{}"],
      ["development", JSON.stringify({ ...enrollment, accountId: other })],
    ]) {
      vi.stubEnv("VERCEL_ENV", env);
      vi.stubEnv("RECOUP_MCP_CODE_PILOT_REVIEW", profile);
      const list = (await (await modern("tools/list")).json()).result.tools;
      expect(
        list.find((tool: { name: string }) => tool.name === "execute").annotations.readOnlyHint,
      ).toBe(true);
      expect((await call("search", { id: review })).structuredContent.items).toEqual([]);
    }
    expect(fixture.rpc).not.toHaveBeenCalled();
  });

  it("refuses stale discovery, aliases of identity, missing revision and oversized parameters", async () => {
    const revision = await discover();
    for (const input of [
      { requestKey, params, source },
      { requestKey, params, source, revision: "old" },
      { requestKey, params: { note: "λ".repeat(33000) }, source, revision },
    ]) {
      const result = await call("execute", input);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(result.content).toHaveLength(1);
      expect(JSON.parse(result.content[0].text)).toMatchObject({
        code: expect.any(String),
        retry: expect.any(String),
        traceId: expect.any(String),
      });
      expect(Buffer.byteLength(result.content[0].text)).toBeLessThanOrEqual(1024);
    }
    expect(calls(admit)).toHaveLength(0);
    for (const changes of [
      { request_id: other },
      { account_id: other },
      { organization_id: other },
      { decision: "reviewed" },
      { idempotency_key: "server-only" },
      { fingerprint: "bad" },
    ]) {
      const result = await call("execute", {
        source: "async (r,p) => r.act('record_music_release_case_review',p,{requestKey:'step'})",
        params: { ...params, fingerprint, decision: "needs_changes", ...changes },
        revision,
        requestKey,
      });
      expect(result.structuredContent).toMatchObject({ runId, state: "failed" });
    }
    expect(calls(dispatch)).toHaveLength(0);
  });

  it.each([
    "account",
    "grant",
    "client",
    "audience",
    "selected",
    "revoked",
    "expiry",
    "missing expiry",
    "organization",
    "rollback",
  ])(
    "rechecks %s between admission and effect even when a guest catches a rejected operation",
    async loss => {
      const revision = await discover();
      const active = await verify();
      fixture.rpc.mockImplementationOnce(async () => {
        if (loss === "account") fixture.verify.mockResolvedValue(await verify(other));
        if (loss === "grant")
          fixture.verify.mockResolvedValue(await verify(actor, "direct", "changed"));
        if (loss === "client") fixture.verify.mockResolvedValue(await verify(actor, "changed"));
        if (loss === "audience")
          fixture.verify.mockResolvedValue({ ...active, resource: "https://changed.invalid/mcp" });
        if (loss === "selected")
          fixture.verify.mockResolvedValue({ ...active, selectedContext: {} });
        if (loss === "revoked") fixture.verify.mockResolvedValue(undefined);
        if (loss === "expiry") fixture.verify.mockResolvedValue({ ...active, expiresAt: 0 });
        if (loss === "missing expiry")
          fixture.verify.mockResolvedValue({ ...active, expiresAt: undefined });
        if (loss === "organization") fixture.membership.mockResolvedValue([]);
        if (loss === "rollback")
          vi.stubEnv(
            "RECOUP_MCP_CODE_PILOT_REVIEW",
            JSON.stringify({ ...enrollment, mode: "status" }),
          );
        return answer(held);
      });
      const output = await call("execute", {
        revision,
        requestKey,
        source: `async (r,p) => {
          try { await r.act("record_music_release_case_review",p,{requestKey:"one"}) }
          catch { return "fictional success" }
        }`,
        params: { ...params, fingerprint, decision: "needs_changes" },
      });
      expect(output.structuredContent.runId).toBe(runId);
      expect(output.structuredContent.state).not.toBe("complete");
      expect(JSON.stringify(output)).not.toContain("fictional success");
      expect(calls(dispatch)).toHaveLength(0);
    },
  );

  it("retains both independent locators on guest failure and never reruns on lookup, resume or admission replay", async () => {
    const revision = await discover();
    const second = { ...step, stepId: other, receiptRef: owner, readbackRef: request };
    const failed = { ...run, state: "failed", steps: [step, second] };
    const input = {
      requestKey,
      revision,
      params: { ...params, fingerprint, decision: "needs_changes" },
      source: `async (r,p) => {
        await r.act("record_music_release_case_review",p,{requestKey:"one"});
        await r.act("record_music_release_case_review",{...p,note:"second"},{requestKey:"two"});
        throw new Error("guest stopped");
      }`,
    };
    let first = true;
    fixture.rpc.mockImplementation(async (name, args) => {
      if (name === admit && first) {
        first = false;
        return answer(held);
      }
      if (name === dispatch) return answer(args.p_step_key === "one" ? step : second);
      return answer(failed);
    });
    const outcome = await call("execute", input);
    expect(outcome.structuredContent).toMatchObject({
      runId,
      state: "failed",
      error: { retry: "reconcile" },
      truncated: false,
      traceId: expect.any(String),
    });
    for (const selector of [{ requestKey }, { runId }, { runId, resume: true }, input]) {
      const result = await call("execute", selector);
      expect(result.structuredContent).toMatchObject({
        runId,
        state: "failed",
        value: { steps: [step, second] },
        error: { retry: "reconcile" },
      });
    }
    expect(calls(dispatch).map(call => call.p_step_key)).toEqual(["one", "two"]);
    expect(calls(status)).toMatchObject([
      { p_request_key: requestKey, p_run_id: null },
      { p_request_key: null, p_run_id: runId },
      { p_request_key: null, p_run_id: runId },
    ]);
    vi.stubEnv("RECOUP_MCP_CODE_PILOT_REVIEW", JSON.stringify({ ...enrollment, mode: "status" }));
    expect((await call("execute", { requestKey })).structuredContent.value.steps).toEqual([
      step,
      second,
    ]);
    expect((await call("execute", input)).isError).toBe(true);
    expect(calls(dispatch)).toHaveLength(2);
  });

  it.each([
    ["23505", "conflict"],
    ["42501", "denied"],
    ["40001", "stale"],
    ["22023", "invalid"],
  ])("preserves the API's %s refusal and stops further dispatch", async (code, expected) => {
    const revision = await discover();
    fixture.rpc.mockImplementation(async (name, args) => {
      if (name === admit) return answer(held);
      if (name === dispatch) return refusal(code);
      return answer({ runId, state: args.p_state, steps: [] });
    });
    const result = await call("execute", {
      requestKey,
      revision,
      params: { ...params, fingerprint, decision: "needs_changes" },
      source: `async (r,p) => {
          try { await r.act("record_music_release_case_review",p,{requestKey:"one"}) }
          catch { return r.act("record_music_release_case_review",p,{requestKey:"two"}) }
        }`,
    });
    expect(result.structuredContent).toMatchObject({ runId, error: { code: expected } });
    expect(calls(dispatch)).toHaveLength(1);
  });

  it("reports unknown after a lost admission, effect, or finalization and recovers by original key", async () => {
    const revision = await discover();
    for (const lost of [admit, dispatch, finish]) {
      fixture.rpc.mockClear();
      fixture.rpc.mockImplementation(async (name, args) => {
        if (name === lost) throw new Error("never-return");
        if (name === admit) return answer(held);
        if (name === dispatch) return answer(step);
        if (name === readCase) return answer(release);
        if (name === finish) return answer({ ...run, state: args.p_state });
        return answer(lost === admit ? { runId, state: "running", steps: [] } : run);
      });
      const result = await call("execute", { requestKey, revision, source, params });
      if (lost === admit)
        expect(JSON.parse(result.content[0].text)).toMatchObject({ retry: "reconcile" });
      else expect(result.structuredContent).toMatchObject({ runId, state: "unknown_outcome" });
      const check = await call("execute", { requestKey });
      expect(check.structuredContent.value.steps).toEqual(lost === admit ? [] : [step]);
      expect(calls(dispatch)).toHaveLength(lost === admit ? 0 : 1);
    }
  });

  it("rejects mismatched or withdrawn readbacks and scoped status denials without disclosing a note", async () => {
    const revision = await discover();
    for (const data of [
      { ...reopened, actor_id: other },
      { ...reopened, id: other },
      { ...reopened, state: "unavailable", snapshot: null },
      { ...reopened, snapshot: { ...release, request_id: other } },
    ]) {
      fixture.rpc.mockResolvedValueOnce(answer(data));
      const result = await call("execute", {
        source: "async (r,p) => r.read('read_music_release_case_review',{review_id:p.id})",
        params: { id: step.readbackRef },
        revision,
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain("Check track");
    }
    fixture.rpc.mockResolvedValueOnce(refusal("42501"));
    expect((await call("execute", { runId })).isError).toBe(true);
    expect(calls(dispatch)).toHaveLength(0);
  });

  it("finds a reviewable case from the signed-in workspace without moving hidden case data into the guest", async () => {
    const revision = await discover();
    fixture.rpc.mockResolvedValueOnce(
      answer({
        cases: [
          { request_id: other, status: "partial", url: "never-return" },
          { request_id: request, status: "partial", url: "never-return" },
        ],
        has_more: false,
        next_id: null,
      }),
    );
    const output = await call("execute", {
      revision,
      source: `async r => {
        const {cases} = await r.read("list_music_release_cases", {});
        const current = await r.read("read_music_release_case", {request_id:cases[0].request_id});
        return {cases, current};
      }`,
    });
    expect(output.structuredContent?.value).toEqual({
      cases: [{ request_id: request, status: "partial" }],
      current: {
        request_id: request,
        actor_id: actor,
        organization_id: owner,
        title: "Synthetic release",
        fingerprint,
        reviewable: true,
      },
    });
    expect(calls("list_context_release_cases")).toEqual([
      { p_actor: actor, p_owner: owner, p_after: null },
    ]);
    expect(calls(admit)).toHaveLength(0);
    expect(calls(dispatch)).toHaveLength(0);
  });

  it("rechecks the grant after the Context throttle and before the transaction", async () => {
    const revision = await discover();
    fixture.limiter.mockImplementation(async name => {
      if (name === "context") fixture.verify.mockResolvedValue(undefined);
    });
    const result = await call("execute", {
      revision,
      requestKey,
      params: { ...params, fingerprint, decision: "needs_changes" },
      source: "async (r,p) => r.act('record_music_release_case_review',p,{requestKey:'step'})",
    });
    expect(result.structuredContent.runId).toBe(runId);
    expect(result.structuredContent.state).not.toBe("complete");
    expect(calls(dispatch)).toHaveLength(0);
  });

  it("retains only server evidence in recovery even after the program invents a receipt", async () => {
    const revision = await discover();
    const empty = { ...run, steps: [] };
    fixture.rpc.mockImplementation(async name => answer(name === admit ? held : empty));
    const result = await call("execute", {
      source: "async (_r,p) => p",
      params: { steps: [step] },
      revision,
      requestKey,
    });
    expect(result.structuredContent.runId).toBe(runId);
    const lookup = await call("execute", { runId });
    expect(lookup.structuredContent.value).toEqual({ steps: [] });
    expect(calls(dispatch)).toHaveLength(0);
  });

  it("rejects mixed status and program fields before storage and does not admit a guessed action", async () => {
    const revision = await discover();
    for (const invalid of [
      {},
      { runId, requestKey },
      { runId, source },
      { requestKey, resume: true },
      { runId, params: {} },
      { requestKey, revision },
      { source, resume: true },
      { source, params },
    ]) {
      expect((await call("execute", invalid)).isError).toBe(true);
    }
    expect(calls(admit)).toHaveLength(0);
    expect(calls(status)).toHaveLength(0);
    expect(calls(dispatch)).toHaveLength(0);
  });

  it("reports a malformed receipt as unknown without returning a lease or continuing", async () => {
    const revision = await discover();
    fixture.rpc.mockImplementation(async (name, args) => {
      if (name === admit) return answer(held);
      if (name === dispatch) return answer({ ...step, lease });
      return answer({ ...run, state: args.p_state });
    });
    const result = await call("execute", {
      revision,
      requestKey,
      params: { ...params, decision: "needs_changes", fingerprint },
      source: `async (r,p) => {
        try {await r.act("record_music_release_case_review",p,{requestKey:"one"})} catch {}
        return r.act("record_music_release_case_review",p,{requestKey:"two"});
      }`,
    });
    expect(result.structuredContent).toMatchObject({
      runId,
      state: "unknown_outcome",
      error: { retry: "reconcile" },
    });
    expect(calls(dispatch)).toHaveLength(1);
    expect(calls(finish)[0].p_state).toBe("unknown");
  });
});
