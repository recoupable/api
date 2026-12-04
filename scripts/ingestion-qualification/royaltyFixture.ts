import { syntheticWorkbook } from "../../lib/ingestion/__tests__/syntheticWorkbook.ts";

export const statement = syntheticWorkbook({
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

export const contract = {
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
} as const;
