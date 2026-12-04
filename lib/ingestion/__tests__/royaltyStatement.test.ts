import { describe, expect, it } from "vitest";
import {
  inspectIngestionWorkbook,
  ingestionContractSchema,
  runIngestionPipeline,
} from "../portableIngestion";
import { syntheticWorkbook } from "./syntheticWorkbook";

const statement = syntheticWorkbook({
  Digital: [
    ["Account", "Line", "Amount"],
    ["001", "D-01", "90.004"],
  ],
  Physical: [
    ["Account", "Line", "Net royalty"],
    ["001", "P-01", "9.996"],
  ],
  Summary: [
    ["Reported account", "001"],
    ["Reported total", "100.00"],
  ],
});

const contract = ingestionContractSchema.parse({
  version: "synthetic-royalty-1",
  fields: [
    { source: "Account", name: "account", type: "string" },
    { source: "Line", name: "line", type: "string" },
    { source: "Amount", name: "amount", type: "decimal" },
  ],
  business_keys: ["account", "line"],
  workbook: {
    sheets: [
      { name: "Digital", role: "data" },
      { name: "Physical", role: "data", columns: { "Net royalty": "Amount" } },
      {
        name: "Summary",
        role: "control",
        checks: [{ cell: "B2", field: "amount", where: { account: "001" } }],
      },
    ],
  },
});

describe("synthetic royalty statement", () => {
  it("shows the physical source layout before reviewing a mapping", () => {
    const sheets = inspectIngestionWorkbook(statement);
    expect(sheets.map(sheet => sheet.name)).toEqual(["Digital", "Physical", "Summary"]);
    expect(sheets[1].samples).toEqual([
      { row: 1, cells: ["Account", "Line", "Net royalty"], clipped: false },
      { row: 2, cells: ["001", "P-01", "9.996"], clipped: false },
    ]);
  });

  it("reconciles both tabs to the statement total for the reviewed account", async () => {
    const result = await runIngestionPipeline(statement, "xlsx", contract);
    expect(result.status).toBe("ready");
    expect(result.controls[0]).toMatchObject({
      actual: "100",
      passed: true,
      source_sheet: "Summary",
      source_cell: "B2",
    });
    expect(result.silver.records.map(row => [row.source_sheet, row.source_row])).toEqual([
      ["Digital", 2],
      ["Physical", 2],
    ]);
    expect(result.gold?.records.map(row => row.amount)).toEqual(["90.004", "9.996"]);
    expect(await runIngestionPipeline(statement, "xlsx", contract)).toEqual(result);
  });

  it("holds a misassigned account even when the total still balances", async () => {
    const incorrect = ingestionContractSchema.parse({
      ...contract,
      ignored_columns: ["Account"],
      fields: contract.fields.map(field =>
        field.name === "account" ? { name: "account", constant: "002", type: "string" } : field,
      ),
    });
    const result = await runIngestionPipeline(statement, "xlsx", incorrect);
    expect(result.status).toBe("held");
    expect(result.gold).toBeNull();
    expect(result.controls[0]?.passed).toBe(false);
  });
});
