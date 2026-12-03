import { expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { ingestionContractSchema } from "../ingestionContractSchema";
import { runIngestionPipeline } from "../runIngestionPipeline";

const contract = ingestionContractSchema.parse({
  version: "events",
  fields: [{ source: "Item", name: "item", type: "string" }],
  workbook: { sheets: [{ name: "Events", role: "data" }] },
});
function run(cell: string, shared?: string, version: "1" | "2" = "2") {
  const sheet =
    '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>' +
    '<row r="2"><c r="A2" t="inlineStr"><is><t>before</t></is></c></row><row r="3">' +
    cell +
    "</row></sheetData></worksheet>";
  const bytes = zipSync({
    "xl/workbook.xml": strToU8(
      '<workbook><sheets><sheet name="Events" r:id="r1"/></sheets></workbook>',
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    "xl/worksheets/sheet1.xml": strToU8(sheet),
    ...(shared ? { "xl/sharedStrings.xml": strToU8("<sst><si>" + shared + "</si></sst>") } : {}),
  });
  return runIngestionPipeline(
    bytes,
    "xlsx",
    version === "2"
      ? contract
      : ingestionContractSchema.parse({
          version: "legacy",
          fields: contract.fields,
          sheet: "Events",
        }),
  );
}
it.each(["inline", "shared"])(
  "preserves XML order and spacing of literal and rich %s strings",
  async kind => {
    const text =
      '<r><rPr><b/></rPr><t>Q&amp;A</t></r><t xml:space="preserve"> and </t><r><t>résumé</t></r><rPh sb="0" eb="1"><t>phonetic</t></rPh>';
    const result =
      kind === "shared"
        ? await run('<c r="A3" t="s"><v>0</v></c>', text)
        : await run('<c r="A3" t="inlineStr"><is>' + text + "</is></c>");
    expect(result).toMatchObject({
      status: "ready",
      gold: { records: [{ item: "before" }, { item: "Q&A and résumé" }] },
    });
  },
);
it.each([
  '<c r="A3" t="inlineStr"/>',
  '<c r="A3" t="inlineStr"><is/></c>',
  '<c r="A3" t="inlineStr"><is><unknown/></is></c>',
  '<c r="A3" t="inlineStr"><is><r><rPr/></r></is></c>',
  '<c r="A3" t="inlineStr"><is><t><bad/></t></is></c>',
  '<c r="A3" t="inlineStr"><is><t>third</t></is><v>fourth</v></c>',
  '<c r="A3" t="str"><is><t>third</t></is><v>fourth</v></c>',
])(
  "rejects unsupported or conflicting native payload %s instead of dropping the row",
  async cell => {
    expect(await run(cell)).toMatchObject({ status: "rejected", gold: null });
  },
);
it("reads a supported explicitly empty text node as a blank cell", async () => {
  expect(await run('<c r="A3" t="inlineStr"><is><t/></is></c>')).toMatchObject({
    status: "ready",
    gold: { records: [{ item: "before" }] },
  });
});
it("retains the pinned engine-1 output for a mixed string during replay", async () => {
  const text = "<r><t>red</t></r><t> and </t><r><t>blue</t></r>";
  const result = await run('<c r="A3" t="s"><v>0</v></c>', text, "1");
  expect(result.gold).toMatchObject({
    engine_version: "1",
    records: [{ item: "before" }, { item: " and " }],
  });
});
