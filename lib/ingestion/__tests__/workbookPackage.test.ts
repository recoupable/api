import { describe, expect, it } from "vitest";
import { syntheticWorkbook } from "./syntheticWorkbook";
import { ingestionContractSchema } from "../schemas";
import { runIngestionPipeline } from "../runIngestionPipeline";

const inventory = {
  version: "inventory-v1",
  fields: [
    { name: "sku", source: "SKU", type: "string" },
    { name: "quantity", source: "Qty", type: "integer" },
  ],
  business_keys: ["sku"],
  workbook: {
    sheets: [
      { name: "East", role: "data", header_row: 2, columns: { "Units shipped": "Qty" } },
      { name: "West", role: "data" },
      { name: "Control", role: "control", checks: [{ cell: "B2", field: "quantity" }] },
      { name: "Notes", role: "ignore", reason: "Warehouse instructions" },
    ],
  },
};
const tabs = {
  West: [
    ["SKU", "Qty"],
    ["0004", "6"],
  ],
  East: [["Shipping report"], ["SKU", "Units shipped"], ["0003", "4"]],
  Control: [
    ["Metric", "Total"],
    ["Dispatched", "10"],
  ],
  Notes: [["Warehouse instructions"]],
};
const run = (sheets: Record<string, string[][]>, contract: unknown = inventory) =>
  runIngestionPipeline(syntheticWorkbook(sheets), "xlsx", ingestionContractSchema.parse(contract));

describe("declared workbook packages", () => {
  it("preserves XML characters in sheet names and text and reads a total in column AA", async () => {
    const item = `Research & "design" <prototype> 'A'`;
    const bytes = syntheticWorkbook({
      "R&D": [
        ["Item", "Qty"],
        [item, 3],
      ],
      Summary: [[...Array<string>(26).fill(""), 3]],
    });
    const contract = ingestionContractSchema.parse({
      version: "r-and-d",
      fields: [
        { name: "item", source: "Item", type: "string" },
        { name: "quantity", source: "Qty", type: "integer" },
      ],
      workbook: {
        sheets: [
          { name: "R&D", role: "data" },
          { name: "Summary", role: "control", checks: [{ field: "quantity", cell: "AA1" }] },
        ],
      },
    });
    expect(await runIngestionPipeline(bytes, "xlsx", contract)).toMatchObject({
      status: "ready",
      gold: { records: [{ item, quantity: "3" }] },
      silver: { records: [{ source_row: 2, source_sheet: "R&D" }] },
      controls: [{ actual: "3", expected: "3", source_cell: "AA1", passed: true }],
    });
  });

  it("reads in contract order, reconciles a source cell and keeps exact sheet coverage", async () => {
    const result = await run(tabs);
    expect(result.status).toBe("ready");
    expect(result.gold).toMatchObject({
      engine_version: "2",
      records: [
        { sku: "0003", quantity: "4" },
        { sku: "0004", quantity: "6" },
      ],
    });
    expect(result.silver.records.map(r => [r.source_sheet, r.source_row])).toEqual([
      ["East", 3],
      ["West", 2],
    ]);
    expect(result.controls).toEqual([
      {
        field: "quantity",
        expected: "10",
        actual: "10",
        passed: true,
        source_sheet: "Control",
        source_cell: "B2",
      },
    ]);
    expect(result.silver).toMatchObject({
      sheets: [
        { name: "East", role: "data", rows_read: 1 },
        { name: "West", role: "data", rows_read: 1 },
        { name: "Control", role: "control" },
        { name: "Notes", role: "ignore", reason: "Warehouse instructions" },
      ],
    });
  });
  it("withholds gold for missing or undeclared worksheets, even if all detail rows balance", async () => {
    const { Notes: _notes, ...missing } = tabs;
    for (const source of [missing, { ...tabs, Unexpected: [["Other income"]] }]) {
      expect(await run(source)).toMatchObject({
        status: "rejected",
        gold: null,
        issues: [{ code: "SHEET_COVERAGE_MISMATCH" }],
      });
    }
  });
  it("holds stale totals and keys repeated across sheets with reviewable coordinates", async () => {
    const result = await run({
      ...tabs,
      West: [
        ["SKU", "Qty"],
        ["0003", "5"],
      ],
    });
    expect(result.status).toBe("held");
    expect(result.gold).toBeNull();
    expect(result.issues).toContainEqual({ code: "DUPLICATE_KEY", row: 2, source_sheet: "West" });
    expect(result.controls[0]).toMatchObject({
      actual: "9",
      expected: "10",
      passed: false,
      source_sheet: "Control",
      source_cell: "B2",
    });
  });
  it("handles recording income in currency-specific control groups using the same reader", async () => {
    const c = {
      version: "revenue",
      fields: [
        { name: "amount", type: "decimal", source: "Net" },
        { name: "currency", type: "string", source: "CCY" },
      ],
      workbook: {
        sheets: [
          { name: "Digital", role: "data" },
          { name: "Physical", role: "data", columns: { Receipts: "Net" } },
          {
            name: "Totals",
            role: "control",
            checks: [
              { cell: "B1", field: "amount", where: { currency: "USD" } },
              { cell: "B2", field: "amount", where: { currency: "CAD" } },
            ],
          },
        ],
      },
    };
    const result = await run(
      {
        Digital: [
          ["CCY", "Net"],
          ["USD", "0.105"],
          ["CAD", "3.11"],
        ],
        Physical: [
          ["Receipts", "CCY"],
          ["0.195", "USD"],
        ],
        Totals: [
          ["USD", "0.30"],
          ["CAD", "3.11"],
        ],
      },
      c,
    );
    expect(result.status).toBe("ready");
    expect(result.controls.map(c => c.actual)).toEqual(["0.3", "3.11"]);
  });
  it("rejects aliases that hide another column, and missing or invalid control cells", async () => {
    for (const source of [
      { ...tabs, East: [["Title"], ["SKU", "Qty", "Units shipped"], ["0003", "7", "4"]] },
      { ...tabs, Control: [["Total"], ["10"]] },
      {
        ...tabs,
        Control: [
          ["Metric", "Total"],
          ["Dispatched", "unavailable"],
        ],
      },
    ])
      expect(await run(source)).toMatchObject({ status: "rejected", gold: null });
  });
  it("requires reviewed coverage, numeric controls, and compatible selectors", () => {
    for (const rules of [
      { ...inventory, sheet: "West" },
      {
        ...inventory,
        workbook: {
          sheets: [
            { name: "East", role: "data" },
            { name: "East", role: "ignore", reason: "duplicate" },
          ],
        },
      },
      {
        ...inventory,
        workbook: { sheets: [{ name: "Notes", role: "ignore", reason: "no data" }] },
      },
      {
        ...inventory,
        workbook: {
          sheets: [
            { name: "East", role: "data" },
            { name: "Control", role: "control", checks: [{ cell: "B1", field: "sku" }] },
          ],
        },
      },
      {
        ...inventory,
        workbook: { sheets: [{ name: "East", role: "data", columns: { X: "unmapped" } }] },
      },
    ])
      expect(ingestionContractSchema.safeParse(rules).success).toBe(false);
  });
  it("cannot apply a workbook contract to another source format", async () => {
    expect(
      await runIngestionPipeline(
        Buffer.from("SKU,Qty\nX,10"),
        "csv",
        ingestionContractSchema.parse(inventory),
      ),
    ).toMatchObject({ status: "rejected", issues: [{ code: "WORKBOOK_FORMAT_REQUIRED" }] });
  });
  it("requires an empty data sheet to have its mapped columns", async () => {
    expect(
      await run({
        ...tabs,
        West: [["SKU", "Qty"]],
        Control: [
          ["Units", "Expected"],
          ["Shipped", "4"],
        ],
      }),
    ).toMatchObject({ status: "ready" });
    expect(
      await run({
        ...tabs,
        West: [["Read me"]],
        Control: [
          ["Units", "Expected"],
          ["Shipped", "4"],
        ],
      }),
    ).toMatchObject({ status: "rejected", gold: null });
  });
  it("reconciles native scientific-number tokens in a control cell at subcent precision", async () => {
    const bytes = syntheticWorkbook({
      Data: [["Quantity"], [0.0000001], [0.0000002]],
      Summary: [[0.0000003]],
    });
    const c = ingestionContractSchema.parse({
      version: "micro-units",
      fields: [{ name: "quantity", source: "Quantity", type: "decimal" }],
      workbook: {
        sheets: [
          { name: "Data", role: "data" },
          { name: "Summary", role: "control", checks: [{ field: "quantity", cell: "A1" }] },
        ],
      },
    });
    expect(await runIngestionPipeline(bytes, "xlsx", c)).toMatchObject({
      status: "ready",
      controls: [{ expected: "0.0000003", actual: "0.0000003", passed: true }],
    });
    const invalid = syntheticWorkbook({
      Data: [["Quantity"], [0.0000001]],
      Summary: [["1e999999"]],
    });
    expect(await runIngestionPipeline(invalid, "xlsx", c)).toMatchObject({
      status: "rejected",
      issues: [{ code: "CONTROL_CELL_INVALID" }],
    });
  });
});
