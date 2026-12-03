import { getIngestionEngineVersion } from "./getIngestionEngineVersion";
import { IngestionDecimal } from "./ingestionDecimal";
import type {
  GoldArtifact,
  IngestionContract,
  IngestionFormat,
  IngestionIssue,
  IngestionReader,
  SourceRow,
  Values,
} from "./types";

/** Apply the optional aggregation and retain its projected field types and version. */
export function buildIngestionGold(
  rows: SourceRow[],
  contract: IngestionContract,
  format: IngestionFormat | IngestionReader,
): GoldArtifact | { issue: IngestionIssue } {
  let records = rows.map(r => r.values);
  if (contract.aggregate) {
    const groups = new Map<string, Values>();
    for (const row of records) {
      const key = JSON.stringify(contract.aggregate.group_by.map(k => row[k]));
      const group =
        groups.get(key) ??
        Object.fromEntries([
          ...contract.aggregate.group_by.map(k => [k, row[k]]),
          ...contract.aggregate.sums.map(k => [k, "0"]),
        ]);
      for (const name of contract.aggregate.sums) {
        if (row[name] === null) {
          return { issue: { code: "NULL_AGGREGATE", field: name } };
        }
        group[name] = new IngestionDecimal(group[name]!).plus(row[name]!).toFixed();
      }
      groups.set(key, group);
    }
    records = [...groups.values()];
  }
  return {
    engine_version:
      typeof format === "string"
        ? getIngestionEngineVersion(contract)
        : `1/${format.id}@${format.version}`,
    contract_version: contract.version,
    records,
    field_types: Object.fromEntries(
      contract.fields
        .filter(
          f =>
            !contract.aggregate ||
            [...contract.aggregate.group_by, ...contract.aggregate.sums].includes(f.name),
        )
        .map(f => [f.name, f.type]),
    ),
  };
}
