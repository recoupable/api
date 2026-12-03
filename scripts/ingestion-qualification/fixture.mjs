import { readFile } from "node:fs/promises";

export const expected = [
  { item: "0007", units: "4" },
  { item: "0023", units: "6" },
];

// SHA-256 of each fully specified contract, independently calculated over recursively
// sorted compact JSON. The ready and held cases intentionally share their version label.
export const expectedContractDigests = {
  ready: "4b218a7250d019c363dc72fea5527eb056982fb05e6ec57680f73898326f1cd7",
  held: "dc1fb45d2780fdb34f197214532868edb017ca2ea672b8d89e36dde4b263db06",
};
const fieldDefaults = {
  nullable: false,
  trim: false,
  decimal_separator: ".",
  thousands_separator: "",
};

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
        { name: "item", source: "Item", type: "string", ...fieldDefaults },
        { name: "units", source: "Units", type: "integer", ...fieldDefaults },
      ],
      business_keys: ["item"],
      header_row: 1,
      records_path: [],
      delimiter: ",",
      ignored_columns: [],
      workbook: {
        sheets: [
          { name: "North", role: "data", header_row: 1, columns: {} },
          { name: "South", role: "data", header_row: 1, columns: {} },
          {
            name: "Summary",
            role: "control",
            checks: [{ cell: "B1", field: "units", tolerance: "0", where: {} }],
          },
        ],
      },
      controls: held ? [{ field: "units", expected: "11", tolerance: "0", where: {} }] : [],
    },
  };
}
