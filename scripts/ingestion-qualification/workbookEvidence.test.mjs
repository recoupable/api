import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { test } from "vitest";
import {
  hashIngestionBytes,
  hashIngestionValue,
  ingestionContractSchema,
  runIngestionPipeline,
} from "../../lib/ingestion/portableIngestion.ts";
import { fixture } from "./fixture.mjs";
import { verifyWorkbookPublication } from "./verifyWorkbookPublication.mjs";
import { verifyWorkbookReceipt } from "./verifyWorkbookReceipt.mjs";

test.each(["ready", "held"])(
  "the merged core produces the %s evidence required by the operator",
  async state => {
    const body = await fixture("synthetic-org", "local-check", state === "held");
    const contract = ingestionContractSchema.parse(body.contract);
    const bytes = Buffer.from(body.source.content_base64, "base64");
    const result = await runIngestionPipeline(bytes, "xlsx", contract);
    const artifact = JSON.parse(JSON.stringify(result.gold));
    const first = { job_id: "a".repeat(64), dataset_id: "22222222-2222-4222-8222-222222222222" };
    const evidence = {
      job_id: first.job_id,
      status: result.status,
      engine_version: "2",
      rows_read: result.rows_read,
      rows_output: artifact?.records.length ?? 0,
      source_sha256: hashIngestionBytes(bytes),
      contract_sha256: hashIngestionValue(contract),
      controls: result.controls,
      silver_sha256: hash("sha256", JSON.stringify(result.silver)),
      gold_sha256: artifact ? hash("sha256", JSON.stringify(artifact)) : null,
    };
    const receipt = { state, body, first, evidence, mcpEvidence: structuredClone(evidence) };
    verifyWorkbookReceipt(receipt);
    assert.throws(
      () => verifyWorkbookReceipt({ ...receipt, first: { ...first, job_id: "b".repeat(64) } }),
      /job/,
    );
    const page = {
      ...first,
      field_types: artifact?.field_types,
      records: (artifact?.records ?? []).map((record, i) => ({ row_number: i + 1, record })),
      gold_sha256: evidence.gold_sha256,
      next_after: null,
    };
    const values = {
      imports: {
        imports: [
          {
            ...first,
            filename: body.source.filename,
            format: body.source.format,
            status: evidence.status,
            source_sha256: evidence.source_sha256,
            rows_read: evidence.rows_read,
            rows_output: evidence.rows_output,
            gold_sha256: evidence.gold_sha256,
          },
        ],
        next_after: null,
      },
      records: page,
      gold: { job_id: first.job_id, stage: "gold", artifact },
      silver: {
        job_id: first.job_id,
        stage: "silver",
        artifact: JSON.parse(JSON.stringify(result.silver)),
      },
      bronze: {
        job_id: first.job_id,
        stage: "bronze",
        artifact: { ...body.source, source_sha256: evidence.source_sha256 },
      },
    };
    const unavailable = [];
    const denied = [];
    const options = {
      state,
      body,
      evidence,
      first,
      params: { job_id: first.job_id, organization_id: "synthetic-org" },
      key: "local",
      outsider: "other",
      expectDenied: async ({ action, stage }) => denied.push(stage ?? action),
      readMcp: async ({ action, stage }) => values[stage ?? action],
      expectUnavailable: async ({ action, stage }) => unavailable.push(stage ?? action),
      http: async ({ params, statuses, key }) => {
        if (key === "other") {
          assert.deepEqual(statuses, [403]);
          return;
        }
        const name = params.stage ?? params.action;
        const heldOutput = state === "held" && ["gold", "records"].includes(name);
        assert.deepEqual(statuses, [heldOutput ? 409 : 200]);
        return { body: values[name] };
      },
    };
    await verifyWorkbookPublication(options);
    assert.deepEqual(denied.sort(), ["bronze", "gold", "imports", "records", "silver"]);
    assert.deepEqual(unavailable.sort(), state === "held" ? ["gold", "records"] : []);
    // The public import projection omits these fields today. Reject disagreement if exposed.
    const entry = values.imports.imports[0];
    for (const field of ["engine_version", "contract_sha256", "silver_sha256"]) {
      entry[field] = "wrong";
      await assert.rejects(() => verifyWorkbookPublication(options), /import/i);
      entry[field] = evidence[field];
      await verifyWorkbookPublication(options);
      delete entry[field];
    }
    // A matching digest cannot establish that either sheet survived processing.
    const savedSilver = values.silver.artifact;
    values.silver.artifact = { records: [] };
    evidence.silver_sha256 = hash("sha256", JSON.stringify(values.silver.artifact));
    await assert.rejects(() => verifyWorkbookPublication(options), /silver/i);
    values.silver.artifact = savedSilver;
    evidence.silver_sha256 = hash("sha256", JSON.stringify(savedSilver));
    const another = { ...values.imports.imports[0] };
    values.imports.imports.push(another);
    await assert.rejects(() => verifyWorkbookPublication(options), /import/i);
    values.imports.imports.pop();
    if (state === "ready") {
      page.dataset_id = "33333333-3333-4333-8333-333333333333";
      await assert.rejects(() => verifyWorkbookPublication(options), /catalog/i);
      page.dataset_id = first.dataset_id;
      // A self-consistent receipt and artifact digest cannot make incorrect field types valid.
      artifact.field_types.units = "string";
      evidence.gold_sha256 = hash("sha256", JSON.stringify(artifact));
      page.gold_sha256 = evidence.gold_sha256;
      values.imports.imports[0].gold_sha256 = evidence.gold_sha256;
      await assert.rejects(() => verifyWorkbookPublication(options), /field types/);
    }
  },
);
