import { IngestionDecimal } from "./ingestionDecimal";
import type { SourceRow, SourceControl, PipelineEvidence } from "./types";

/** Evaluate declared controls on normalized detail rows using exact decimal totals. */
export function evaluateIngestionControls(
  rows: SourceRow[],
  controls: SourceControl[],
): PipelineEvidence["controls"] {
  return controls.map(control => {
    const records = rows.filter(r =>
      Object.entries(control.where).every(([k, v]) => r.values[k] === v),
    );
    const values = records.map(r => r.values[control.field]);
    const valid = records.length > 0 && values.every(v => typeof v === "string");
    const actual = valid
      ? values.reduce((n, value) => n.plus(value!), new IngestionDecimal(0)).toFixed()
      : "unavailable";
    const passed =
      valid && new IngestionDecimal(actual).minus(control.expected).abs().lte(control.tolerance);
    return {
      field: control.field,
      expected: control.expected,
      actual,
      passed,
      ...(control.source_sheet
        ? { source_sheet: control.source_sheet, source_cell: control.source_cell }
        : {}),
    };
  });
}
