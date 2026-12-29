import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  mappingRequestSchema,
  reviewIngestionMapping,
  runIngestionPipeline,
} from "@recoupable/ingestion";

// Synthetic, single-process example. A durable host supplies its own authenticated scope and store.
const objects = new Map();
const context = {
  actor: "reviewer",
  scope: "account/reviewer",
  store: {
    read: async key => objects.get(key) ?? null,
    async create(key, bytes) {
      if (objects.has(key)) return false;
      objects.set(key, bytes);
      return true;
    },
  },
};
const review = request => reviewIngestionMapping(request, context);
const inspect = bytes =>
  review({
    operation: "inspect",
    source: {
      kind: "inline",
      filename: "gauge.csv",
      format: "csv",
      content_base64: bytes.toString("base64"),
    },
  });
assert.deepEqual(
  mappingRequestSchema.options.map(s => s.shape.operation.value),
  ["inspect", "propose", "dry_run", "revise", "accept", "replay"],
);

const bytes = Buffer.from("Gauge,Depth,Rain mm\n001,9,1.125\n002,6,2.000\n");
const source = await inspect(bytes);
const target = {
  version: "rain-1",
  fields: [
    { name: "gauge", type: "string", source: "Gauge", evidence_ref: "Synthetic gauge register" },
    { name: "rain", type: "decimal", aliases: ["Depth"], unit: "mm" },
  ],
  business_keys: ["gauge"],
  exclusions: [{ source: "Rain mm", reason: "Unverified sensor" }],
  controls: [{ field: "rain", expected: "3.125" }],
};
const draft = await review({ operation: "propose", source_id: source.source_id, target });
const check = await review({ operation: "dry_run", proposal_id: draft.proposal_id });
assert.equal(check.status, "held");
assert.equal(check.controls[0].actual, "15");
assert.equal(check.rows_held, 2);

// The fixture supplies independent evidence for this decision. Never auto-accept an unfamiliar feed.
const revised = await review({
  operation: "revise",
  run_id: check.run_id,
  reason: "Depth measures the reservoir",
  target: {
    ...target,
    version: "rain-2",
    fields: [
      target.fields[0],
      {
        name: "rain",
        type: "decimal",
        source: "Rain mm",
        unit: "mm",
        evidence_ref: "Synthetic gauge handbook",
      },
    ],
    exclusions: [{ source: "Depth", reason: "Reservoir depth" }],
  },
});
const dry = await review({ operation: "dry_run", proposal_id: revised.proposal_id });
assert.equal(dry.status, "eligible");
assert.equal(dry.previous.rows_held, 2);
assert.equal(dry.rows_held, 0);
assert.equal(dry.controls[0].actual, "3.125");
const approval = await review({
  operation: "accept",
  run_id: dry.run_id,
  reason: "Verified both column definitions and gauge total",
});
const replay = { operation: "replay", acceptance_id: approval.acceptance_id };
const ready = await review(replay);
assert.equal(ready.status, "ready");
assert.deepEqual(await review(replay), ready);
const result = await runIngestionPipeline(bytes, "csv", ready.contract);
assert.equal(result.gold.records[0].gauge, "001");
const changed = await inspect(Buffer.from("Gauge,Depth,Precipitation\n003,8,3.125\n"));
const drift = await review({ ...replay, source_id: changed.source_id });
assert.equal(drift.status, "held");
assert.ok(drift.drift.some(change => change.source === "Precipitation"));
assert.deepEqual(await review(replay), ready);
console.log(
  "Verified mapping review, explicit acceptance, repeat delivery and bounded layout drift.",
);

// Both detail sheets reconcile. A statement total alone cannot identify the payee.
const statement = await readFile(
  new URL("synthetic-royalty.xlsx", import.meta.resolve("@recoupable/ingestion")),
);
const workbook = await review({
  operation: "inspect",
  source: {
    kind: "inline",
    filename: "synthetic-royalty.xlsx",
    format: "xlsx",
    content_base64: statement.toString("base64"),
  },
});
assert.deepEqual(
  workbook.tables.map(t => t.name),
  ["Digital", "Physical", "Summary"],
);
const royalty = {
  version: "statement-1",
  business_keys: ["account", "line"],
  fields: [
    { name: "account", type: "string", source: "Account", allowed_values: ["001"] },
    { name: "line", type: "string", source: "Line", evidence_ref: "Synthetic line dictionary" },
    {
      name: "amount",
      type: "decimal",
      source: "Amount",
      unit: "USD",
      evidence_ref: "Synthetic statement legend",
    },
  ],
  workbook: {
    sheets: [
      { name: "Digital", role: "data" },
      { name: "Physical", role: "data", columns: { "Net royalty": "Amount" } },
      { name: "Summary", role: "control", checks: [{ cell: "B2", field: "amount" }] },
    ],
  },
};
const proposed = await review({
  operation: "propose",
  source_id: workbook.source_id,
  target: royalty,
});
const balanced = await review({ operation: "dry_run", proposal_id: proposed.proposal_id });
assert.equal(balanced.controls[0].actual, "100");
assert.equal(balanced.controls[0].passed, true);
assert.equal(balanced.controls[0].source_sheet, "Summary");
assert.equal(balanced.controls[0].source_cell, "B2");
assert.equal(balanced.status, "held");
assert.equal(balanced.rows_held, 2);
assert.equal(balanced.questions[0].field, "account");
await assert.rejects(
  review({ operation: "accept", run_id: balanced.run_id, reason: "Total matches" }),
  /Mapping not eligible/,
);
const assigned = await review({
  operation: "revise",
  run_id: balanced.run_id,
  reason: "Confirmed account 001 on both tabs against the independent assignment register",
  target: {
    ...royalty,
    version: "statement-2",
    fields: [
      { ...royalty.fields[0], evidence_ref: "Synthetic assignment register entry 001" },
      ...royalty.fields.slice(1),
    ],
  },
});
const confirmed = await review({ operation: "dry_run", proposal_id: assigned.proposal_id });
assert.equal(confirmed.status, "eligible");
assert.equal(confirmed.previous.rows_held, 2);
assert.equal(confirmed.rows_held, 0);
const accepted = await review({
  operation: "accept",
  run_id: confirmed.run_id,
  reason: "Verified the assignment, line keys and independent control",
});
const repeat = { operation: "replay", acceptance_id: accepted.acceptance_id };
const verified = await review(repeat);
assert.equal(verified.status, "ready");
assert.deepEqual(await review(repeat), verified);
const royaltyResult = await runIngestionPipeline(statement, "xlsx", verified.contract);
assert.equal(royaltyResult.status, "ready");
assert.deepEqual(
  royaltyResult.gold.records.map(r => [r.account, r.amount]),
  [
    ["001", "90.004"],
    ["001", "9.996"],
  ],
);
console.log("Verified a balanced multi-sheet statement, account hold, revision and exact replay.");
