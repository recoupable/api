import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { hashIngestionValue } from "../../lib/ingestion/hashIngestionValue.ts";
import { qualifyWorkbook } from "./qualifyWorkbook.ts";
import { parseQualificationArguments } from "./parseQualificationArguments.mjs";

const organization = "11111111-1111-4111-8111-111111111111";
const deployment = "dpl_test";
const job = hashIngestionValue({
  scope: "organization/" + organization,
  idempotency_key: deployment + "-inventory-ready",
});

test("only recovery mode accepts a job ID and requires exactly one", () => {
  const commit = "c".repeat(40);
  const args = ["recover", deployment, commit];
  assert.equal(parseQualificationArguments([...args, job]).recoveryJob, job);
  for (const extra of [[], ["bad"], [job, job]]) {
    assert.throws(() => parseQualificationArguments([...args, ...extra]), /Usage/);
  }
  for (const mode of ["check", "run", "royalty"]) {
    assert.equal(parseQualificationArguments([mode, deployment, commit]).mode, mode);
    assert.throws(() => parseQualificationArguments([mode, deployment, commit, job]), /Usage/);
  }
});

test.each(["unknown", "completed", "different MCP receipt"])(
  "does not submit when the recovery job is %s",
  async failure => {
    const queued = { job_id: job, status: "queued", gold_sha256: null };
    const http = vi.fn(async () => ({
      body: failure === "completed" ? { ...queued, status: "ready" } : queued,
    }));
    const readMcp = async () =>
      failure === "different MCP receipt" ? { ...queued, job_id: "b".repeat(64) } : queued;
    await assert.rejects(
      () =>
        qualifyWorkbook({
          state: "ready",
          deployment,
          organization,
          query: { organization_id: organization },
          recoveryJob: failure === "unknown" ? "a".repeat(64) : job,
          http,
          readMcp,
        }),
      /recovery job/i,
    );
    assert.ok(http.mock.calls.every(([request]) => !request.body));
    if (failure === "unknown") assert.equal(http.mock.calls.length, 0);
  },
);

test("rejects completed replays that change the receipt even with identical IDs", async () => {
  const submitted = { job_id: job, dataset_id: organization, status: "queued" };
  const completed = {
    job_id: job,
    status: "ready",
    engine_version: "2",
    source_sha256: "a".repeat(64),
    contract_sha256: "b".repeat(64),
    silver_sha256: "d".repeat(64),
    gold_sha256: "c".repeat(64),
  };
  let creates = 0;
  const http = async ({ body }) => ({
    body: !body
      ? completed
      : ++creates <= 2
        ? submitted
        : { ...submitted, ...completed, rows_read: 0 },
  });
  await assert.rejects(
    () =>
      qualifyWorkbook({
        state: "ready",
        deployment,
        organization,
        query: { organization_id: organization },
        http,
        readMcp: async () => completed,
      }),
    /completed replay/i,
  );
  assert.equal(creates, 3);
});
