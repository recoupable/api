import { readFile } from "node:fs/promises";

export const expected = [
  { item: "0007", units: "4" },
  { item: "0023", units: "6" },
];

export async function fixture(organization, idempotencyKey, held = false) {
  const source = await readFile(new URL("./inventory.xlsx", import.meta.url));
  return {
    action: "create",
    organization_id: organization,
    idempotency_key: idempotencyKey,
    source: {
      kind: "inline",
      format: "xlsx",
      filename: "synthetic-inventory.xlsx",
      content_base64: source.toString("base64"),
    },
    contract: {
      version: "synthetic-inventory-1",
      fields: [
        { name: "item", source: "Item", type: "string" },
        { name: "units", source: "Units", type: "integer" },
      ],
      business_keys: ["item"],
      workbook: {
        sheets: [
          { name: "North", role: "data" },
          { name: "South", role: "data" },
          { name: "Summary", role: "control", checks: [{ cell: "B1", field: "units" }] },
        ],
      },
      controls: held ? [{ field: "units", expected: "11" }] : [],
    },
  };
}
