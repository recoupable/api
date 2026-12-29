import { getMappingContractInput } from "./getMappingContractInput";
import { ingestionContractSchema } from "../ingestionContractSchema";
import type { IngestionContract, IngestionFormat } from "../types";
import type { InspectionTable } from "./inspectIngestionSource";
import { mappingLayout } from "./mappingLayout";
import type { MappingTarget } from "./mappingRequestSchema";
import { matchMappingFields, type MappingLocation } from "./matchMappingFields";

/** Suggest names only from the supplied vocabulary. Never guess keys, units or controls. */
export function draftIngestionMapping(
  format: IngestionFormat,
  tables: InspectionTable[],
  target: MappingTarget,
) {
  const { layout, questions, sheets } = mappingLayout(format, tables, target);
  const locations = new Map<string, MappingLocation[]>();
  for (const table of tables) {
    const sheet = sheets.find(s => s.name === table.name);
    if (table.name && sheet?.role !== "data") continue;
    for (const source of table.headers) {
      const key =
        sheet?.role === "data" && Object.hasOwn(sheet.columns, source)
          ? sheet.columns[source]
          : source;
      const evidence = locations.get(key) ?? [];
      evidence.push({
        source,
        ...(sheet?.role === "data"
          ? { source_sheet: sheet.name, header_row: sheet.header_row }
          : format === "json" || format === "jsonl"
            ? {}
            : { header_row: target.header_row }),
      });
      locations.set(key, evidence);
    }
  }
  const matches = matchMappingFields(target, locations, questions);
  let contract: IngestionContract | null = null;
  if (matches.every(m => m.source || m.constant !== undefined)) {
    const parsed = ingestionContractSchema.safeParse(getMappingContractInput(target, matches));
    if (parsed.success) contract = parsed.data;
    else {
      // Only the contract's fixed validation messages are safe for review receipts.
      const reasons = new Set(
        parsed.error.issues.filter(i => i.code === "custom").map(i => i.message),
      );
      if (!reasons.size) questions.push({ code: "CONTRACT_INVALID" });
      for (const detail of reasons) questions.push({ code: "CONTRACT_INVALID", detail });
    }
  }
  return { contract, matches, questions, layout };
}
