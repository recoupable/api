import assert from "node:assert/strict";
import { mappingRequestSchema, runIngestionPipeline } from "@recoupable/ingestion";
import { review } from "./review-context.mjs";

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
