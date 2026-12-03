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
    const evidence = {
      status: result.status,
      engine_version: "2",
      rows_read: result.rows_read,
      rows_output: artifact?.records.length ?? 0,
      source_sha256: hashIngestionBytes(bytes),
      contract_sha256: hashIngestionValue(contract),
      controls: result.controls,
      gold_sha256: artifact ? hash("sha256", JSON.stringify(artifact)) : null,
    };
    verifyWorkbookReceipt({ state, body, evidence, mcpEvidence: structuredClone(evidence) });
    const page = {
      records: (artifact?.records ?? []).map((record, i) => ({ row_number: i + 1, record })),
      gold_sha256: evidence.gold_sha256,
      next_after: null,
    };
    const options = {
      state,
      body,
      evidence,
      first: { job_id: "job", dataset_id: "dataset" },
      params: {},
      key: "local",
      readMcp: async ({ action }) => (action === "artifact" ? { artifact } : page),
      http: async ({ statuses }) => assert.deepEqual(statuses, [409]),
    };
    await verifyWorkbookPublication(options);
    if (state === "ready") {
      // A self-consistent receipt and artifact digest cannot make incorrect field types valid.
      artifact.field_types.units = "string";
      evidence.gold_sha256 = hash("sha256", JSON.stringify(artifact));
      page.gold_sha256 = evidence.gold_sha256;
      await assert.rejects(() => verifyWorkbookPublication(options), /field types/);
    }
  },
);
