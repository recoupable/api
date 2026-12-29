import type { MappingTarget } from "./mappingRequestSchema";
import type { MappingQuestion } from "./mappingLayout";

const normalize = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, "");
export interface MappingLocation {
  source: string;
  source_sheet?: string;
  header_row?: number;
}

/** Match declared vocabulary against physical locations and flag decisions that require review. */
export function matchMappingFields(
  target: MappingTarget,
  locations: Map<string, MappingLocation[]>,
  questions: MappingQuestion[],
) {
  const { fields, exclusions } = target;
  const controls = [
    ...target.controls,
    ...(target.workbook?.sheets ?? []).flatMap(s => (s.role === "control" ? s.checks : [])),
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
  return matches;
}
