import { expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { INGESTION_MAX_ROWS } from "../const";
import { runIngestionPipeline } from "../runIngestionPipeline";
import { ingestionContractSchema } from "../ingestionContractSchema";

const contract = ingestionContractSchema.parse({
  version: "test",
  fields: [{ source: "Item", name: "item", type: "string" }],
});

it.each(["<x:f>SUM(1,1)</x:f><v>2</v>", "<v><nested>2</nested></v>"])(
  "rejects ambiguous native Excel cell content %s",
  async cell => {
    const sheet =
      '<worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row><row r="2"><c r="A2">' +
      cell +
      "</c></row></sheetData></worksheet>";
    const bytes = zipSync({
      "xl/workbook.xml": strToU8(
        '<workbook><sheets><sheet name="Events" r:id="r1"/></sheets></workbook>',
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      "xl/worksheets/sheet1.xml": strToU8(sheet),
    });
    const result = await runIngestionPipeline(bytes, "xlsx", contract);
    expect(result).toMatchObject({
      status: "rejected",
      issues: [{ code: "FORMULA_OR_CELL_INVALID" }],
      gold: null,
    });
  },
);

it("enforces the input row bound before parsing JSONL records", async () => {
  const source = '{"Item":"ok"}\n'.repeat(INGESTION_MAX_ROWS) + "extra malformed record";
  const result = await runIngestionPipeline(Buffer.from(source), "jsonl", contract);
  expect(result.issues).toEqual([{ code: "RECORDS_INVALID" }]);
});

it.each(["json", "jsonl"] as const)(
  "accepts only native JSONB text in %s keys and values",
  async format => {
    for (const invalid of ["\0", "\ud800", "\udfff"]) {
      for (const row of [{ Item: invalid }, { [invalid]: "a", Item: "a" }]) {
        const text = JSON.stringify(format === "json" ? [row] : row);
        expect(await runIngestionPipeline(Buffer.from(text), format, contract)).toMatchObject({
          status: "rejected",
          issues: [{ code: "TEXT_INVALID" }],
          gold: null,
        });
      }
    }
    const row = { Item: "🪴\nleaf" };
    const text = JSON.stringify(format === "json" ? [row] : row);
    expect((await runIngestionPipeline(Buffer.from(text), format, contract)).gold?.records).toEqual(
      [{ item: row.Item }],
    );
  },
);
