import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { expect, it } from "vitest";
import { INGESTION_MAX_BYTES } from "../const";
import { inspectIngestionWorkbook } from "../inspectIngestionWorkbook";
import { syntheticWorkbook } from "./syntheticWorkbook";

it("retains the rest of the workbook when a reference tab contains a formula", () => {
  const files = unzipSync(syntheticWorkbook({ Detail: [["ID"], ["007"]], Reference: [[2]] }));
  const path = "xl/worksheets/sheet2.xml";
  files[path] = strToU8(strFromU8(files[path]).replace("<v>2</v>", "<f>1+1</f><v>2</v>"));
  expect(inspectIngestionWorkbook(zipSync(files))).toEqual([
    {
      name: "Detail",
      samples: [
        { row: 1, cells: ["ID"], clipped: false },
        { row: 2, cells: ["007"], clipped: false },
      ],
    },
    { name: "Reference", samples: [], issue: "FORMULA_OR_CELL_INVALID" },
  ]);
});

it("skips blank rows, caps samples and clips complete code points", () => {
  const prefix = "a".repeat(199) + "🎵";
  const data = [[""], [prefix + "z"], [prefix], ["3"], ["4"], ["5"], ["6"]];
  const [{ samples }] = inspectIngestionWorkbook(syntheticWorkbook({ Data: data }));
  expect(samples.map(sample => sample.row)).toEqual([2, 3, 4, 5, 6]);
  expect(samples[0]).toEqual({ row: 2, cells: [prefix], clipped: true });
  expect(samples[1]).toEqual({ row: 3, cells: [prefix], clipped: false });
});

it("rejects invalid input size and workbook sheet counts", () => {
  expect(() => inspectIngestionWorkbook(new Uint8Array())).toThrow("FILE_SIZE_INVALID");
  expect(() => inspectIngestionWorkbook(new Uint8Array(INGESTION_MAX_BYTES + 1))).toThrow(
    "FILE_SIZE_INVALID",
  );
  expect(() => inspectIngestionWorkbook(syntheticWorkbook({}))).toThrow("SHEET_LIMIT");
  const tabs = Object.fromEntries(Array.from({ length: 101 }, (_, i) => ["Tab" + i, []]));
  expect(() => inspectIngestionWorkbook(syntheticWorkbook(tabs))).toThrow("SHEET_LIMIT");
});

it("rejects two labels pointing to the same physical sheet", () => {
  const files = unzipSync(syntheticWorkbook({ First: [["A"]], Second: [["B"]] }));
  const path = "xl/_rels/workbook.xml.rels";
  files[path] = strToU8(strFromU8(files[path]).replace("sheet2.xml", "sheet1.xml"));
  expect(() => inspectIngestionWorkbook(zipSync(files))).toThrow("SHEET_COVERAGE_MISMATCH");
});
