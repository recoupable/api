import { expect, it } from "vitest";
import { strToU8, strFromU8, zipSync, unzipSync } from "fflate";
import { syntheticWorkbook } from "./syntheticWorkbook";
import { runIngestionPipeline } from "../runIngestionPipeline";
import { ingestionContractSchema } from "../ingestionContractSchema";
import { INGESTION_MAX_ARTIFACT_BYTES } from "../const";
import { ingestionCompletionSchema } from "../ingestionCompletionSchema";
const field = { name: "item", source: "Item", type: "string" };
const legacy = ingestionContractSchema.parse({ version: "1", fields: [field], sheet: "Detail" });
const contract = ingestionContractSchema.parse({
  version: "packages",
  fields: [field],
  workbook: {
    sheets: [
      { role: "data", name: "Detail" },
      { role: "ignore", name: "Notes", reason: "Reference" },
    ],
  },
});
const source = { Detail: [["Item"], ["a"]], Notes: [["Read me"]] };
it("rejects inherited or unsupported format names at the portable boundary", async () => {
  for (const format of ["constructor", "toString", "not-a-format"]) {
    expect(
      await runIngestionPipeline(Buffer.from("Item\na"), format as "csv", legacy),
    ).toMatchObject({ status: "rejected", issues: [{ code: "FORMAT_UNSUPPORTED" }] });
  }
});
it("rejects duplicate worksheet names before selecting a legacy or package tab", async () => {
  const f = unzipSync(syntheticWorkbook(source));
  f["xl/workbook.xml"] = strToU8(
    strFromU8(f["xl/workbook.xml"]).replace('name="Notes"', 'name="Detail"'),
  );
  for (const c of [legacy, contract])
    expect(await runIngestionPipeline(zipSync(f), "xlsx", c)).toMatchObject({
      status: "rejected",
      gold: null,
    });
});
it("requires ignored worksheet parts to exist", async () => {
  const f = unzipSync(syntheticWorkbook(source));
  delete f["xl/worksheets/sheet2.xml"];
  expect(await runIngestionPipeline(zipSync(f), "xlsx", contract)).toMatchObject({
    status: "rejected",
    gold: null,
  });
});
it("rejects repeated physical headers even when mapped by alias in a workbook package", async () => {
  const c = ingestionContractSchema.parse({
    ...contract,
    workbook: { sheets: [{ name: "Detail", role: "data", columns: { "Source Item": "Item" } }] },
  });
  expect(
    await runIngestionPipeline(
      syntheticWorkbook({ Detail: [["Source Item"], ["a"], ["Source Item"]] }),
      "xlsx",
      c,
    ),
  ).toMatchObject({ status: "rejected", issues: [{ code: "REPEATED_HEADER" }] });
});
it("retains legacy single-sheet string rows that happen to equal their headers", async () => {
  const source = syntheticWorkbook({ Detail: [["Item"], ["Item"]] });
  expect(await runIngestionPipeline(source, "xlsx", legacy)).toMatchObject({
    status: "ready",
    gold: { engine_version: "1", records: [{ item: "Item" }] },
  });
});
it("counts the entire silver envelope including coverage before declaring a package ready", async () => {
  const constant = "x".repeat(1950);
  const data = [["Item"]];
  let bytes = 0;
  for (let n = 2; n <= 10001; n++) {
    const row = { source_row: n, source_sheet: "Detail", values: { item: "a", note: constant } };
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes + size > INGESTION_MAX_ARTIFACT_BYTES - 1024) break;
    bytes += size;
    data.push(["a"]);
  }
  const ignored = Array.from({ length: 75 }, (_, n) => ({
    name: "Reference" + n,
    role: "ignore",
    reason: "r".repeat(200),
  }));
  const tabs = { Detail: data, ...Object.fromEntries(ignored.map(s => [s.name, [["Info"]]])) };
  const c = ingestionContractSchema.parse({
    version: "oversize",
    fields: [field, { name: "note", constant, type: "string" }],
    workbook: { sheets: [{ name: "Detail", role: "data" }, ...ignored] },
  });
  const result = await runIngestionPipeline(syntheticWorkbook(tabs), "xlsx", c);
  expect(result.status).toBe("rejected");
  expect(result.gold === null).toBe(true);
  expect(result.issues).toContainEqual({ code: "OUTPUT_SIZE_LIMIT" });
  expect(Buffer.byteLength(JSON.stringify(result.silver))).toBeLessThanOrEqual(
    INGESTION_MAX_ARTIFACT_BYTES,
  );
});
it("validates persisted control source coordinates and their sheet", () => {
  const marker = {
    status: "ready",
    job_id: "a".repeat(64),
    source_sha256: "b".repeat(64),
    gold_sha256: "c".repeat(64),
    silver_sha256: "d".repeat(64),
    engine_version: "2",
    rows_read: 1,
    rows_output: 1,
    issues: [],
    issue_count: 0,
    issues_truncated: 0,
  };
  for (const coordinates of [
    { source_sheet: "Summary", source_cell: "" },
    { source_sheet: "Summary", source_cell: "CW1" },
    { source_sheet: "Summary", source_cell: "A1048577" },
    { source_cell: "A1" },
  ]) {
    expect(
      ingestionCompletionSchema.safeParse({
        ...marker,
        controls: [{ field: "amount", expected: "1", actual: "1", passed: true, ...coordinates }],
      }).success,
    ).toBe(false);
  }
});
