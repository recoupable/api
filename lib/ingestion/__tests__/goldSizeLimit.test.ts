import { expect, it, vi } from "vitest";
import { ingestionContractSchema } from "../ingestionContractSchema";
import { runIngestionPipeline } from "../runIngestionPipeline";
import { syntheticWorkbook } from "./syntheticWorkbook";

vi.mock("../const", async importOriginal => ({
  ...(await importOriginal<typeof import("../const")>()),
  INGESTION_MAX_ARTIFACT_BYTES: 4096,
}));

it("retains sheet coverage and control coordinates when only the gold artifact exceeds its budget", async () => {
  // The gold field_types map repeats the field names. Silver only carries them once.
  const dimensions = Array.from({ length: 20 }, (_, i) => ({
    name: `dimension_${i}_${"x".repeat(40)}`,
    type: "string",
    constant: "a".repeat(100),
  }));
  const contract = ingestionContractSchema.parse({
    version: "1",
    fields: [{ name: "qty", source: "Qty", type: "integer" }, ...dimensions],
    workbook: {
      sheets: [
        { name: "Data", role: "data" },
        { name: "Total", role: "control", checks: [{ cell: "A1", field: "qty" }] },
      ],
    },
  });
  const source = syntheticWorkbook({ Data: [["Qty"], [3]], Total: [[3]] });
  expect(await runIngestionPipeline(source, "xlsx", contract)).toMatchObject({
    status: "rejected",
    gold: null,
    issues: [{ code: "OUTPUT_SIZE_LIMIT" }],
    rows_read: 1,
    silver: {
      records: [],
      sheets: [
        { name: "Data", role: "data", rows_read: 1 },
        { name: "Total", role: "control" },
      ],
    },
    controls: [{ passed: true, actual: "3", source_sheet: "Total", source_cell: "A1" }],
  });
});
