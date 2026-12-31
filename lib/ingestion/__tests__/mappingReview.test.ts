import { describe, expect, it } from "vitest";
import {
  hashIngestionValue,
  ingestionContractSchema,
  runIngestionPipeline,
} from "../portableIngestion";
import {
  statement,
  contract as royalty,
} from "../../../scripts/ingestion-qualification/royaltyFixture";
import { mappingHarness, owner } from "./mappingHarness";
import { syntheticWorkbook } from "./syntheticWorkbook";

const rainfall = {
  version: "rain-1",
  fields: [
    { name: "station", type: "string", source: "Site", evidence_ref: "Station register" },
    { name: "rain", type: "decimal", aliases: ["Depth"], unit: "mm" },
  ],
  business_keys: ["station"],
  controls: [{ field: "rain", expected: "3.125" }],
  exclusions: [{ source: "Rain mm", reason: "Unverified channel" }],
};
const observed = "Site,Depth,Rain mm\n001,4.22,1.125\n002,8.101,2.000\n";
const corrected = {
  ...rainfall,
  version: "rain-2",
  fields: [
    rainfall.fields[0],
    {
      name: "rain",
      type: "decimal",
      source: "Rain mm",
      unit: "mm",
      evidence_ref: "Gauge manual, section 4",
    },
  ],
  exclusions: [{ source: "Depth", reason: "Reservoir depth, not a rainfall reading" }],
};
describe("portable mapping review", () => {
  it("shows a plausible wrong alias and its effect, then binds the accepted correction to this run", async () => {
    const { review, inline, objects } = mappingHarness();
    const source = await review({ operation: "inspect", source: inline(observed) });
    expect(source.tables[0]).toMatchObject({
      headers: ["Site", "Depth", "Rain mm"],
      samples: [
        { row: 2, cells: ["001", "4.22", "1.125"] },
        { row: 3, cells: ["002", "8.101", "2.000"] },
      ],
    });
    const draft = await review({
      operation: "propose",
      source_id: source.source_id,
      target: rainfall,
    });
    expect(draft.matches).toMatchObject([
      {
        field: "station",
        source: "Site",
        key: true,
        type: "string",
        evidence_ref: "Station register",
      },
      { field: "rain", source: "Depth", type: "decimal", unit: "mm", basis: "alias" },
    ]);
    expect(draft.target.exclusions).toEqual(rainfall.exclusions);
    const held = await review({ operation: "dry_run", proposal_id: draft.proposal_id });
    expect(held).toMatchObject({ operation: "dry_run", scope: "account/" + owner });
    expect(held).toMatchObject({
      status: "held",
      rows_read: 2,
      rows_held: 2,
      controls: [{ actual: "12.321", passed: false }],
    });
    expect(held.questions).toContainEqual(
      expect.objectContaining({ code: "CONFIRM_SOURCE", field: "rain" }),
    );
    expect(held).not.toHaveProperty("gold");
    await expect(
      review({ operation: "accept", run_id: held.run_id, reason: "looks plausible" }),
    ).rejects.toThrow("Mapping not eligible");
    await expect(
      review({ operation: "revise", run_id: held.run_id, target: rainfall, reason: "copy" }),
    ).rejects.toThrow("New mapping version required");
    const revision = await review({
      operation: "revise",
      run_id: held.run_id,
      target: corrected,
      reason: "Use measured rainfall",
    });
    expect(revision).toMatchObject({
      decision: "revise",
      actor: owner,
      parent_run_id: held.run_id,
      reason: "Use measured rainfall",
    });
    const result = await review({ operation: "dry_run", proposal_id: revision.proposal_id });
    expect(result).toMatchObject({
      status: "eligible",
      rows_held: 0,
      controls: [{ actual: "3.125", passed: true }],
      previous: { rows_held: 2, controls: [{ actual: "12.321" }] },
      questions: [],
    });
    const accept = {
      operation: "accept",
      run_id: result.run_id,
      reason: "Checked instrument dictionary and independent total",
    } as const;
    const approved = await review(accept);
    expect(approved).toMatchObject({
      decision: "accept",
      version: "rain-2",
      scope: "account/" + owner,
      actor: owner,
      run_id: result.run_id,
      contract_sha256: hashIngestionValue(revision.contract),
    });
    expect(await review(accept)).toEqual(approved);
    const replay = { operation: "replay", acceptance_id: approved.acceptance_id } as const;
    const first = await review(replay);
    expect(first).toMatchObject({
      status: "ready",
      rows_held: 0,
      questions: [],
      contract: revision.contract,
      source_sha256: source.source_sha256,
    });
    const count = objects.size;
    expect(await review(replay)).toEqual(first);
    expect(objects.size).toBe(count);
    const another = await review({
      operation: "inspect",
      source: inline("Rain mm,Depth,Site\n3.125,17,003\n"),
    });
    expect(await review({ ...replay, source_id: another.source_id })).toMatchObject({
      status: "ready",
      rows_read: 1,
      questions: [],
      contract: revision.contract,
    });
    const changed = await review({
      operation: "inspect",
      source: inline(observed.replace("Rain mm", "New measure")),
    });
    const drift = await review({ ...replay, source_id: changed.source_id });
    expect(drift.status).toBe("held");
    expect(drift.drift).toEqual(
      expect.arrayContaining([
        { code: "COLUMN_ADDED", source: "New measure" },
        { code: "COLUMN_REMOVED", source: "Rain mm" },
      ]),
    );
    expect(drift.questions.some(q => q.field === "station")).toBe(false);
    expect(drift).not.toHaveProperty("gold_sha256");
    expect(await review(replay)).toEqual(first);
    expect(await review({ operation: "dry_run", proposal_id: draft.proposal_id })).toEqual(held);
  });

  it("distinguishes missing, ambiguous and unevidenced critical fields even if controls pass", async () => {
    const { review, inline } = mappingHarness();
    const { source_id } = await review({
      operation: "inspect",
      source: inline("Site,Depth,Rain mm\n001,3.125,3.125"),
    });
    const proposal = await review({
      operation: "propose",
      source_id,
      target: {
        ...rainfall,
        exclusions: [],
        fields: [
          { name: "station", type: "string" },
          { name: "rain", type: "decimal", aliases: ["Depth", "Rain mm"] },
        ],
      },
    });
    expect(proposal.questions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "FIELD_UNMATCHED", field: "station" }),
        expect.objectContaining({
          code: "FIELD_AMBIGUOUS",
          field: "rain",
          candidates: ["Depth", "Rain mm"],
        }),
      ]),
    );
    expect((await review({ operation: "dry_run", proposal_id: proposal.proposal_id })).status).toBe(
      "held",
    );
    const guessed = await review({ operation: "propose", source_id, target: rainfall });
    const report = await review({ operation: "dry_run", proposal_id: guessed.proposal_id });
    expect(report).toMatchObject({ status: "held", controls: [{ passed: true }] });
    await expect(
      review({ operation: "accept", run_id: report.run_id, reason: "total agrees" }),
    ).rejects.toThrow("Mapping not eligible");
  });

  it("validates all inventory values, including rows outside the JSON sample, with the ordinary core", async () => {
    const { review, inline } = mappingHarness();
    const records = Array.from({ length: 8 }, (_, i) => ({
      bin: "B" + i,
      condition: i === 7 ? "unknown" : "shelved",
      items: 1,
    }));
    const bytes = Buffer.from(JSON.stringify({ inventory: records }));
    const layout = { records_path: ["inventory"] };
    const inspected = await review({ operation: "inspect", source: inline(bytes, "json"), layout });
    expect(inspected.tables[0].samples).toHaveLength(5);
    const target = {
      ...layout,
      version: "shelf-1",
      fields: [
        { name: "bin", source: "bin", type: "string", evidence_ref: "Shelf labels" },
        {
          name: "condition",
          source: "condition",
          type: "string",
          allowed_values: ["shelved", "missing"],
          evidence_ref: "Stock rules",
        },
        { name: "items", type: "integer" },
      ],
      business_keys: ["bin"],
    };
    const draft = await review({ operation: "propose", source_id: inspected.source_id, target });
    const held = await review({ operation: "dry_run", proposal_id: draft.proposal_id });
    expect(held).toMatchObject({
      status: "held",
      rows_read: 8,
      rows_held: 1,
      totals: { items: "8" },
    });
    expect(held.dispositions).toContainEqual(
      expect.objectContaining({ source_row: 8, status: "held" }),
    );
    const direct = await runIngestionPipeline(
      bytes,
      "json",
      ingestionContractSchema.parse(draft.contract),
    );
    expect(direct).toMatchObject({
      status: "held",
      gold: null,
      issues: [{ code: "VALUE_OUT_OF_POLICY", field: "condition", row: 8 }],
    });
    const fixed = await review({
      operation: "inspect",
      source: inline(bytes.toString().replace("unknown", "missing"), "json"),
      layout,
    });
    const proposal = await review({ operation: "propose", source_id: fixed.source_id, target });
    const run = await review({ operation: "dry_run", proposal_id: proposal.proposal_id });
    const accepted = await review({
      operation: "accept",
      run_id: run.run_id,
      reason: "Confirmed stock list",
    });
    const replay = { operation: "replay", acceptance_id: accepted.acceptance_id } as const;
    expect(await review(replay)).toMatchObject({ status: "ready", rows_read: 8 });
    expect(await review({ ...replay, source_id: inspected.source_id })).toMatchObject({
      status: "held",
      rows_held: 1,
      drift: [],
    });
  });

  it("requires account evidence even for a balanced cross-sheet statement and preserves the independent cell", async () => {
    const { review, inline } = mappingHarness();
    const { source_id, tables } = await review({
      operation: "inspect",
      source: inline(statement, "xlsx"),
    });
    expect(tables.map(t => t.name)).toEqual(["Digital", "Physical", "Summary"]);
    const target = {
      ...royalty,
      fields: royalty.fields.map(f =>
        f.name === "account"
          ? { ...f, critical: true, allowed_values: ["001"] }
          : { ...f, evidence_ref: "Statement layout" },
      ),
      workbook: {
        sheets: [
          ...royalty.workbook.sheets.slice(0, 2),
          { name: "Summary", role: "control", checks: [{ cell: "B2", field: "amount" }] },
        ],
      },
    };
    const draft = await review({ operation: "propose", source_id, target });
    const run = await review({ operation: "dry_run", proposal_id: draft.proposal_id });
    expect(run).toMatchObject({
      status: "held",
      questions: [{ code: "CONFIRM_SOURCE", field: "account" }],
      controls: [{ passed: true, actual: "100", source_cell: "B2", source_sheet: "Summary" }],
    });
    await expect(
      review({ operation: "accept", run_id: run.run_id, reason: "balanced" }),
    ).rejects.toThrow("Mapping not eligible");
    const revised = await review({
      operation: "revise",
      run_id: run.run_id,
      reason: "Confirm account against assignment register",
      target: {
        ...target,
        version: "statement-2",
        fields: target.fields.map(f => ({ ...f, evidence_ref: "Assignment register" })),
      },
    });
    const dry = await review({ operation: "dry_run", proposal_id: revised.proposal_id });
    const { acceptance_id } = await review({
      operation: "accept",
      run_id: dry.run_id,
      reason: "Reconciled account",
    });
    const replay = await review({ operation: "replay", acceptance_id });
    expect(replay).toMatchObject({
      status: "ready",
      totals: { amount: "100" },
      dispositions: [
        { source_sheet: "Digital", source_row: 2 },
        { source_sheet: "Physical", source_row: 2 },
      ],
    });
    const wrong = syntheticWorkbook({
      Digital: [
        ["Account", "Line", "Amount"],
        ["002", "D-01", "90.004"],
      ],
      Physical: [
        ["Account", "Line", "Net royalty"],
        ["001", "P-01", "9.996"],
      ],
      Summary: [["Total"], ["", "100.00"]],
    });
    const changed = await review({ operation: "inspect", source: inline(wrong, "xlsx") });
    const conflict = await review({
      operation: "replay",
      acceptance_id,
      source_id: changed.source_id,
    });
    expect(conflict).toMatchObject({
      status: "held",
      controls: [{ actual: "100", passed: true }],
      issues: [{ code: "VALUE_OUT_OF_POLICY", source_sheet: "Digital", row: 2, field: "account" }],
    });
  });
});
