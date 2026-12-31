import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NextRequest } from "next/server";
import { mappingHarness, organization, other, owner } from "./mappingHarness";
import type { MappingRequest, MappingResponse } from "../portableIngestion";
import { executeIngestionJob } from "../executeIngestionJob";
import { ingestionOperationHandler } from "../ingestionOperationHandler";
import { processIngestionOperation } from "../processIngestionOperation";
import { registerIngestionTool } from "@/lib/mcp/tools/ingestion/registerIngestionTool";
import { createIngestionDependencies } from "../createIngestionDependencies";
import { resolveAccountId } from "@/lib/mcp/resolveAccountId";
import { validateAuthContext } from "@/lib/auth/validateAuthContext";
import { readIngestionQuery } from "../readIngestionQuery";

vi.mock("@/lib/auth/validateAuthContext", () => ({ validateAuthContext: vi.fn() }));
vi.mock("@/lib/mcp/resolveAccountId", () => ({ resolveAccountId: vi.fn() }));
vi.mock("../createIngestionDependencies", () => ({ createIngestionDependencies: vi.fn() }));
vi.mock("../dispatchIngestionJob", () => ({ dispatchIngestionJob: vi.fn() }));

const target = { version: "v1", fields: [{ name: "label", type: "string" }] };
const mapping = (request: unknown) => ({ action: "mapping", request });
const http = (body: unknown) =>
  ingestionOperationHandler(
    new NextRequest("https://test/api/ingestion", { method: "POST", body: JSON.stringify(body) }),
  );

describe("shared mapping operations", () => {
  beforeEach(() => {
    vi.stubEnv("INGESTION_ENABLED", "true");
    vi.mocked(validateAuthContext).mockResolvedValue({
      accountId: owner,
      orgId: null,
      authToken: "test",
    });
    vi.mocked(resolveAccountId).mockResolvedValue({ accountId: owner, error: null });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it("discovers the operations over the real SDK and moves between authenticated HTTP, MCP and the ordinary worker", async () => {
    const { deps, inline } = mappingHarness();
    vi.mocked(createIngestionDependencies).mockReturnValue(deps);
    const server = new McpServer({ name: "test", version: "1" });
    const client = new Client({ name: "test-client", version: "1" });
    registerIngestionTool(server);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    await client.connect(ct);
    try {
      const tool = (await client.listTools()).tools[0];
      expect(tool.name).toBe("ingestion");
      expect(tool.inputSchema.properties).toHaveProperty("request");
      const discovery = JSON.stringify(tool.inputSchema);
      for (const key of [
        "create",
        "mapping",
        "inspect",
        "propose",
        "dry_run",
        "revise",
        "accept",
        "replay",
        "organization_id",
        "evidence_ref",
        "idempotency_key",
      ])
        expect(discovery).toContain('"' + key + '"');
      expect(discovery).not.toContain('"account_id"');
      const call = async (request: unknown) => {
        const response = await client.callTool({
          name: "ingestion",
          arguments: { ...mapping(request), organization_id: organization },
        });
        expect(response.isError).not.toBe(true);
        return JSON.parse((response.content as { text: string }[])[0].text);
      };
      const post = async (request: unknown) => {
        const res = await http({ ...mapping(request), organization_id: organization });
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        return res.json();
      };
      const source = await post({ operation: "inspect", source: inline("Label\nA") });
      expect(source).toMatchObject({ operation: "inspect", scope: "organization/" + organization });
      const { proposal_id } = await call({
        operation: "propose",
        source_id: source.source_id,
        target,
      });
      const dry = await post({ operation: "dry_run", proposal_id });
      const decision = await call({
        operation: "accept",
        run_id: dry.run_id,
        reason: "Label definition checked",
      });
      expect(decision).toMatchObject({ actor: owner, scope: "organization/" + organization });
      const replay = await post({ operation: "replay", acceptance_id: decision.acceptance_id });
      expect(replay).toMatchObject({ status: "ready", rows_read: 1 });
      expect(deps.dispatch).not.toHaveBeenCalled();
      expect(deps.catalog).not.toHaveBeenCalled();
      expect(deps.deliver).not.toHaveBeenCalled();
      expect(deps.limit).toHaveBeenCalledWith(owner, "organization/" + organization, "mapping");
      const create = {
        action: "create",
        organization_id: organization,
        idempotency_key: "first",
        source: { kind: "reviewed", run_id: replay.run_id },
        contract: replay.contract,
      };
      for (const invalid of [
        { ...create, source: { kind: "reviewed", run_id: dry.run_id } },
        { ...create, contract: { ...replay.contract, version: "tampered" } },
      ])
        expect((await http(invalid)).status).toBe(409);
      const res = await http(create);
      expect(res.status).toBe(202);
      const { job_id } = await res.json();
      await executeIngestionJob(owner, organization, job_id, deps);
      const receipt = await (await http(create)).json();
      expect(receipt).toMatchObject({
        job_id,
        status: "ready",
        source_sha256: source.source_sha256,
        gold_sha256: replay.gold_sha256,
      });
      const fromJob = await call({ operation: "inspect", source: { kind: "job", job_id } });
      expect(fromJob.source_sha256).toBe(source.source_sha256);
      vi.mocked(resolveAccountId).mockResolvedValue({ accountId: other, error: null });
      expect(
        (
          await client.callTool({
            name: "ingestion",
            arguments: {
              ...mapping({ operation: "replay", acceptance_id: decision.acceptance_id }),
              organization_id: organization,
            },
          })
        ).isError,
      ).toBe(true);
      vi.mocked(validateAuthContext).mockResolvedValue({
        accountId: other,
        orgId: null,
        authToken: "test",
      });
      expect(
        (
          await http({
            ...mapping({ operation: "replay", acceptance_id: decision.acceptance_id }),
            organization_id: organization,
          })
        ).status,
      ).toBe(403);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("retains the same private source when a connector changes, rejects cross-scope receipts, and detects corrupt bytes", async () => {
    const { deps, objects } = mappingHarness();
    vi.mocked(deps.acquire).mockResolvedValueOnce({
      bytes: Buffer.from('[{"label":"A"}]'),
      filename: "fixture.json",
      format: "json",
    });
    const review = async <const Request extends Pick<MappingRequest, "operation">>(
      request: Request,
      actor = owner,
    ) => {
      const result = await processIngestionOperation(actor, mapping(request), deps);
      expect(result).toMatchObject({ operation: request.operation });
      return result as MappingResponse<Request["operation"]>;
    };
    const { source_id } = await review({
      operation: "inspect",
      source: { kind: "connector", connector_id: "fixture" },
    });
    const request = { operation: "propose", source_id, target } as const;
    await expect(review(request, other)).rejects.toThrow("Mapping record not found");
    await expect(
      processIngestionOperation(
        owner,
        { ...mapping(request), organization_id: organization },
        deps,
      ),
    ).rejects.toThrow("Mapping record not found");
    const { proposal_id } = await review(request);
    const { run_id } = await review({ operation: "dry_run", proposal_id });
    const { acceptance_id } = await review({ operation: "accept", run_id, reason: "Reviewed" });
    await expect(review({ operation: "replay", acceptance_id }, other)).rejects.toThrow(
      "Mapping record not found",
    );
    expect(deps.acquire).toHaveBeenCalledTimes(1);
    const original = [...objects.keys()].find(k => k.includes("/originals/"))!;
    objects.set(original, Buffer.from("[]"));
    await expect(review({ operation: "replay", acceptance_id })).rejects.toThrow(
      "Original integrity check failed",
    );
    const key = [...objects.keys()].find(k => k.includes(acceptance_id))!;
    objects.set(key, Buffer.from("{}"));
    await expect(review({ operation: "replay", acceptance_id })).rejects.toThrow();
  });

  it("reopens a held job, corrects its alias and creates a distinct import without changing the first", async () => {
    const { deps, inline, objects } = mappingHarness();
    vi.mocked(createIngestionDependencies).mockReturnValue(deps);
    const post = async (input: unknown) => (await http(input)).json();
    const original = {
      version: "v1",
      fields: [{ name: "count", source: "Ordered", type: "integer" }],
      ignored_columns: ["Received"],
      controls: [{ field: "count", expected: "2" }],
    };
    const { job_id } = await post({
      action: "create",
      idempotency_key: "old",
      source: inline("Ordered,Received\n3,2"),
      contract: original,
    });
    await executeIngestionJob(owner, undefined, job_id, deps);
    const before = await post({ action: "read", job_id });
    expect(before.status).toBe("held");
    const inspected = await post(
      mapping({ operation: "inspect", source: { kind: "job", job_id } }),
    );
    expect(inspected.job).toMatchObject({
      job_id,
      status: "held",
      contract: original,
      controls: [{ actual: "3", passed: false }],
    });
    const proposal = await post(
      mapping({
        operation: "propose",
        source_id: inspected.source_id,
        target: {
          version: "v2",
          fields: [
            {
              name: "count",
              type: "integer",
              source: "Received",
              evidence_ref: "Receipt register",
            },
          ],
          exclusions: [{ source: "Ordered", reason: "Purchase request" }],
          controls: original.controls,
        },
      }),
    );
    const checked = await post(
      mapping({ operation: "dry_run", proposal_id: proposal.proposal_id }),
    );
    expect(checked).toMatchObject({
      status: "eligible",
      controls: [{ actual: "2", passed: true }],
    });
    const accepted = await post(
      mapping({ operation: "accept", run_id: checked.run_id, reason: "Matches receipt" }),
    );
    const ready = await post(
      mapping({ operation: "replay", acceptance_id: accepted.acceptance_id }),
    );
    const replacement = await post({
      action: "create",
      idempotency_key: "new",
      source: { kind: "reviewed", run_id: ready.run_id },
      contract: ready.contract,
    });
    expect(replacement.job_id).not.toBe(job_id);
    await executeIngestionJob(owner, undefined, replacement.job_id, deps);
    const read = { action: "read", job_id: replacement.job_id };
    const completion = await post(read);
    expect(ready.contract_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(completion).toMatchObject({
      status: "ready",
      engine_version: "1",
      contract_sha256: ready.contract_sha256,
      source_sha256: before.source_sha256,
      gold_sha256: ready.gold_sha256,
    });
    const key = `account/${owner}/${replacement.job_id}/result.json`;
    const receipt = objects.get(key)!;
    for (const contract_sha256 of [undefined, "0".repeat(64)]) {
      objects.set(key, Buffer.from(JSON.stringify({ ...completion, contract_sha256 })));
      await expect(processIngestionOperation(owner, read, deps)).rejects.toThrow(
        "Invalid ingestion completion",
      );
    }
    objects.set(key, receipt);
    expect(await post(read)).toEqual(completion);
    expect(await post({ action: "read", job_id })).toEqual(before);
  });

  it("never trusts a supplied approver, guessed confidence, stale access or a GET mutation", async () => {
    const { deps, inline } = mappingHarness();
    const inspect = { operation: "inspect", source: inline("Label\nA") };
    for (const request of [
      { ...inspect, actor: other },
      { operation: "accept", run_id: "a".repeat(64), reason: "ok", policy_id: "self" },
      { operation: "propose", source_id: "b".repeat(64), target: { ...target, confidence: 1 } },
    ])
      await expect(processIngestionOperation(owner, mapping(request), deps)).rejects.toThrow();
    expect(deps.authorize).not.toHaveBeenCalled();
    expect(() => readIngestionQuery("https://test/api/ingestion?action=mapping")).toThrow(
      "Invalid ingestion query",
    );
    vi.mocked(deps.authorize)
      .mockResolvedValueOnce("organization/" + organization)
      .mockRejectedValueOnce(new Error("Access denied"));
    await expect(
      processIngestionOperation(
        owner,
        { ...mapping(inspect), organization_id: organization },
        deps,
      ),
    ).rejects.toThrow("Access denied");
    expect(deps.store.create).not.toHaveBeenCalled();
  });
});
