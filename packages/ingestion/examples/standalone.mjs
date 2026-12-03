import assert from "node:assert/strict";
import {
  hashIngestionBytes,
  hashIngestionValue,
  ingestionContractSchema,
  runIngestionPipeline,
} from "@recoupable/ingestion";

const encode = value => new TextEncoder().encode(value);

// Rainfall readings preserve sub-unit precision and leading zeros in station IDs.
const rainfall = ingestionContractSchema.parse({
  version: "rainfall-1",
  fields: [
    { source: "Station", name: "station", type: "string" },
    { source: "Rain mm", name: "millimeters", type: "decimal" },
  ],
  business_keys: ["station"],
  controls: [{ field: "millimeters", expected: "3.125" }],
});
const observations = encode("Station,Rain mm\n001,1.125\n002,2.000\n");
const format = "csv";
const result = await runIngestionPipeline(observations, format, rainfall);
assert.equal(result.status, "ready");
assert.deepEqual(
  result.gold.records.map(row => ({ ...row })),
  [
    { station: "001", millimeters: "1.125" },
    { station: "002", millimeters: "2" },
  ],
);
assert.equal(result.silver.records[0].source_row, 2);
const receipt = {
  format,
  source_sha256: hashIngestionBytes(observations),
  contract_sha256: hashIngestionValue(rainfall),
  engine_version: result.gold.engine_version,
};
assert.match(receipt.source_sha256, /^[a-f0-9]{64}$/);
assert.equal(receipt.contract_sha256, hashIngestionValue(structuredClone(rainfall)));
assert.notEqual(receipt.source_sha256, hashIngestionBytes(encode("Station,Rain mm\n")));
assert.deepEqual(await runIngestionPipeline(observations, receipt.format, rainfall), result);

const changed = await runIngestionPipeline(
  encode("Station,Rain mm,Calibration\n001,3.125,unknown\n"),
  "csv",
  rainfall,
);
assert.equal(changed.status, "held");
assert.equal(changed.gold, null);
assert.ok(changed.issues.some(issue => issue.code === "UNMAPPED_COLUMN"));

// A library shelf counter uses its own text protocol and versioned reader.
const shelfReader = {
  id: "shelf-log",
  version: "1.0.0",
  read(bytes) {
    return new TextDecoder()
      .decode(bytes)
      .trimEnd()
      .split("\n")
      .map((line, index) => {
        const [shelf, count] = line.split("|");
        return { source_row: index + 1, values: { shelf, count } };
      });
  },
};
const shelfContract = ingestionContractSchema.parse({
  version: "shelf-1",
  fields: [
    { source: "shelf", name: "shelf", type: "string" },
    { source: "count", name: "books", type: "integer" },
  ],
  business_keys: ["shelf"],
  controls: [{ field: "books", expected: "11" }],
});
const shelves = encode("A-03|4\nB-04|7\n");
const inventory = await runIngestionPipeline(shelves, shelfReader, shelfContract);
assert.equal(inventory.status, "ready");
assert.equal(inventory.gold.records[1].books, "7");
assert.equal(inventory.silver.records[1].source_row, 2);
assert.ok(inventory.gold.engine_version.includes("shelf-log@1.0.0"));
assert.deepEqual(await runIngestionPipeline(shelves, shelfReader, shelfContract), inventory);
console.log("Verified rainfall, layout drift, shelf reader and deterministic replay.");
