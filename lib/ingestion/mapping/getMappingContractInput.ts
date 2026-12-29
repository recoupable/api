import type { MappingTarget } from "./mappingRequestSchema";

/** Strip proposal-only evidence and materialize the contract that will be stored with the target. */
export function getMappingContractInput(
  target: MappingTarget,
  matches: { source?: string }[] = [],
) {
  const { fields, exclusions, ...options } = target;
  return {
    ...options,
    ignored_columns: exclusions.map(e => e.source),
    fields: fields.map(
      ({ aliases: _aliases, unit: _unit, critical: _critical, evidence_ref: _ref, ...field }, i) =>
        field.constant === undefined
          ? { ...field, source: field.source ?? matches[i]?.source }
          : field,
    ),
  };
}
