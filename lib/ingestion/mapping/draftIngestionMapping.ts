import { ingestionContractSchema } from "../ingestionContractSchema";
import type { IngestionContract, IngestionFormat } from "../types";
import type { InspectionTable } from "./inspectIngestionSource";
import { mappingLayout } from "./mappingLayout";
import type { MappingTarget } from "./mappingRequestSchema";

const normalize = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, "");
export interface MappingLocation {
  source: string;
  source_sheet?: string;
  header_row?: number;
}

/** Suggest names only from the supplied vocabulary. Never guess keys, units or controls. */
export function draftIngestionMapping(
  format: IngestionFormat,
  tables: InspectionTable[],
  target: MappingTarget,
) {
  const { layout, questions, sheets } = mappingLayout(format, tables, target);
  const { fields, exclusions, ...options } = target;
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
  const controls = [
    ...target.controls,
    ...sheets.flatMap(s => (s.role === "control" ? s.checks : [])),
  ];
  const criticalNames = new Set([
    ...target.business_keys,
    ...controls.flatMap(c => [c.field, ...Object.keys(c.where)]),
    ...(target.aggregate?.group_by ?? []),
    ...(target.aggregate?.sums ?? []),
  ]);
  const names = [...locations.keys()];
  const used = new Set<string>();
  const matches = fields.map(field => {
    const terms = new Set([field.name, ...field.aliases].map(normalize));
    const literal = field.constant !== undefined;
    const candidates = literal
      ? []
      : names.filter(n =>
          field.source !== undefined ? n === field.source : terms.has(normalize(n)),
        );
    const source = candidates.length === 1 ? candidates[0] : undefined;
    const critical =
      literal ||
      field.critical ||
      criticalNames.has(field.name) ||
      !!field.unit ||
      !!field.allowed_values;
    if (literal) {
      if (!field.evidence_ref) questions.push({ code: "CONFIRM_CONSTANT", field: field.name });
    } else if (!source)
      questions.push({
        code: candidates.length ? "FIELD_AMBIGUOUS" : "FIELD_UNMATCHED",
        field: field.name,
        candidates,
        ...(field.source ? { source: field.source } : {}),
      });
    else {
      if (used.has(source)) questions.push({ code: "SOURCE_REUSED", source, field: field.name });
      used.add(source);
      if (critical && (!field.source || !field.evidence_ref))
        questions.push({ code: "CONFIRM_SOURCE", field: field.name, source });
    }
    const basis = field.source
      ? "explicit"
      : source && normalize(source) === normalize(field.name)
        ? "name"
        : "alias";
    return {
      field: field.name,
      type: field.type,
      key: target.business_keys.includes(field.name),
      critical,
      ...(field.unit ? { unit: field.unit } : {}),
      ...(field.evidence_ref ? { evidence_ref: field.evidence_ref } : {}),
      candidates,
      ...(literal ? { basis: "constant", constant: field.constant } : {}),
      ...(source ? { source, basis, locations: locations.get(source) } : {}),
    };
  });
  const ignored_columns = exclusions.map(e => e.source);
  for (const source of ignored_columns)
    if (!locations.has(source)) questions.push({ code: "EXCLUSION_UNMATCHED", source });
  for (const source of names)
    if (
      !used.has(source) &&
      !ignored_columns.includes(source) &&
      !matches.some(m => m.candidates.includes(source))
    )
      questions.push({ code: "COLUMN_UNMAPPED", source });
  let contract: IngestionContract | null = null;
  if (matches.every(m => m.source || m.constant !== undefined)) {
    const parsed = ingestionContractSchema.safeParse({
      ...options,
      ignored_columns,
      fields: fields.map(
        (
          {
            aliases: _aliases,
            unit: _unit,
            critical: _critical,
            evidence_ref: _evidence,
            ...field
          },
          i,
        ) => (field.constant === undefined ? { ...field, source: matches[i].source } : field),
      ),
    });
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
