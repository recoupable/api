import { readFileSync } from "node:fs";

export const statement = readFileSync(new URL("./synthetic-royalty.xlsx", import.meta.url));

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
