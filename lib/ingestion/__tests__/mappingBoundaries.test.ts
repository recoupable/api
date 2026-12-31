import { describe, expect, it } from "vitest";
import {
  hashIngestionValue,
  inspectIngestionSource,
  reviewIngestionMapping,
} from "../portableIngestion";
import { mappingHarness, owner, other } from "./mappingHarness";
import { syntheticWorkbook } from "./syntheticWorkbook";

describe("bounded evidence and revision safety", () => {
  it("reviews a named single sheet and requires independent evidence for a literal field", async () => {
    const { inline, review } = mappingHarness();
    const rows = [["Recount"], ["Count"], ["4"]];
    const layout = { sheet: "Stock", header_row: 2 };
    const inspect = (tabs: Record<string, string[][]>) =>
      review({
        operation: "inspect",
        source: inline(syntheticWorkbook(tabs), "xlsx"),
        layout,
      });
    const source = await inspect({ Stock: rows });
    expect(source.tables[0].headers).toEqual(["Count"]);
    const count = { name: "count", type: "integer" };
    const unit = { name: "unit", type: "string", constant: "each" };
    const target = { version: "count-1", ...layout, fields: [count, unit] };
    const propose = (fields: unknown[]) =>
      review({
        operation: "propose",
        source_id: source.source_id,
        target: { ...target, fields },
      });
    await expect(propose([count, { ...unit, source: "Count" }])).rejects.toThrow();
    await expect(propose([count, { ...unit, aliases: ["Count"] }])).rejects.toThrow();
    const draft = await propose(target.fields);
    expect(draft.matches[1]).toMatchObject({ basis: "constant", constant: "each", critical: true });
    const held = await review({ operation: "dry_run", proposal_id: draft.proposal_id });
    expect(held.questions).toEqual([{ code: "CONFIRM_CONSTANT", field: "unit" }]);
    await expect(
      review({ operation: "accept", run_id: held.run_id, reason: "Guess" }),
    ).rejects.toThrow("Mapping not eligible");
    const revision = await review({
      operation: "revise",
      run_id: held.run_id,
      reason: "Checked stock legend",
      target: {
        ...target,
        version: "count-2",
        fields: [count, { ...unit, evidence_ref: "Stock legend" }],
      },
    });
    const eligible = await review({ operation: "dry_run", proposal_id: revision.proposal_id });
    expect(eligible).toMatchObject({
      status: "eligible",
      engine_version: "1",
      contract: { sheet: "Stock", header_row: 2 },
    });
    const { acceptance_id } = await review({
      operation: "accept",
      run_id: eligible.run_id,
      reason: "Checked unit",
    });
    expect(await review({ operation: "replay", acceptance_id })).toMatchObject({
      status: "ready",
      rows_read: 1,
    });
    const extra = await inspect({ Stock: rows, Other: rows });
    const drift = await review({ operation: "replay", acceptance_id, source_id: extra.source_id });
    expect(drift.status).toBe("held");
    expect(drift.drift).toContainEqual({ code: "SHEET_ADDED", source_sheet: "Other" });
    const invalid = await inspect({ Stock: [["Recount"], ["Count"], ["none"]] });
    expect(
      await review({ operation: "replay", acceptance_id, source_id: invalid.source_id }),
    ).toMatchObject({
      rows_held: 1,
      dispositions: [{ source_row: 3, source_sheet: "Stock", status: "held" }],
    });
  });

  it("keeps independent value failures visible alongside schema drift and explains invalid controls", async () => {
    const { inline, review } = mappingHarness();
    const { source_id } = await review({ operation: "inspect", source: inline("Count\n2") });
    const target = { version: "v1", fields: [{ name: "count", type: "integer" }] };
    const invalid = await review({
      operation: "propose",
      source_id,
      target: { ...target, controls: [{ field: "total", expected: "2" }] },
    });
    expect(invalid.questions).toContainEqual({
      code: "CONTRACT_INVALID",
      detail: "Unknown field reference",
    });
    const proposal = await review({ operation: "propose", source_id, target });
    const dry = await review({ operation: "dry_run", proposal_id: proposal.proposal_id });
    const approval = await review({
      operation: "accept",
      run_id: dry.run_id,
      reason: "Observed integer",
    });
    const changed = await review({ operation: "inspect", source: inline("Count,Notes\nnone,ok") });
    const report = await review({
      operation: "replay",
      acceptance_id: approval.acceptance_id,
      source_id: changed.source_id,
    });
    expect(report.questions).toEqual([
      { code: "COLUMN_ADDED", source: "Notes" },
      { code: "VALUE_INVALID_OR_MISSING", field: "count" },
    ]);
    expect(report.rows_held).toBe(1);
  });

  it("clips Unicode values, retains physical coordinates, and detects late JSON keys", async () => {
    const long = "A".repeat(199) + "🌧";
    const csv = Buffer.from("notes\n\nStation\tReading\n01\t" + long + "Z\n02\t3");
    expect(await inspectIngestionSource(csv, "tsv", { header_row: 3 })).toMatchObject([
      {
        headers: ["Station", "Reading"],
        samples: [
          { row: 4, cells: ["01", long], clipped: true },
          { row: 5, cells: ["02", "3"], clipped: false },
        ],
      },
    ]);
    const jsonl = Buffer.from('\n{"v":1}\n'.repeat(6) + '{"v":2,"late":"x"}');
    const [table] = await inspectIngestionSource(jsonl, "jsonl");
    expect(table.headers).toEqual(["v", "late"]);
    expect(table.samples).toHaveLength(5);
    expect(table.samples[0].row).toBe(2);
    expect((await inspectIngestionSource(Buffer.from("A,A\n1,2"), "csv"))[0].issue).toBe(
      "HEADER_INVALID",
    );
    expect((await inspectIngestionSource(Buffer.from("not a file"), "pdf"))[0].issue).toBe(
      "PDF_LAYOUT_REQUIRED",
    );
    const wide = Array.from({ length: 101 }, (_, n) => JSON.stringify({ ["k" + n]: 1 })).join("\n");
    expect((await inspectIngestionSource(Buffer.from(wide), "jsonl"))[0].issue).toBe(
      "COLUMN_LIMIT",
    );
  });

  it("holds over a thousand row violations, reports exact counts, and limits unresolved questions and examples", async () => {
    const { inline, review } = mappingHarness();
    const { source_id } = await review({
      operation: "inspect",
      source: inline("State\n" + "invalid\n".repeat(1105) + "ok\n"),
    });
    const { proposal_id } = await review({
      operation: "propose",
      source_id,
      target: {
        version: "states-1",
        fields: [
          {
            name: "state",
            type: "string",
            source: "State",
            allowed_values: ["ok"],
            evidence_ref: "Allowed states",
          },
        ],
      },
    });
    const held = await review({ operation: "dry_run", proposal_id });
    expect(held).toMatchObject({
      status: "held",
      rows_read: 1106,
      rows_held: 1105,
      issue_count: 1105,
      question_count: 1,
      dispositions_truncated: 1056,
    });
    expect(held.questions).toEqual([{ code: "VALUE_OUT_OF_POLICY", field: "state" }]);
    expect(held.issues).toHaveLength(50);
    expect(held.dispositions).toHaveLength(50);
    const headers = Array.from({ length: 99 }, (_, i) => "Extra" + i).join(",");
    const unknown = await review({
      operation: "inspect",
      source: inline("State," + headers + "\nok," + "0,".repeat(98) + "0"),
    });
    const wide = await review({
      operation: "propose",
      source_id: unknown.source_id,
      target: { version: "new", fields: [{ name: "state", type: "string" }] },
    });
    expect(wide.questions).toHaveLength(50);
    expect(wide.question_count).toBe(99);
    expect(await review({ operation: "dry_run", proposal_id: wide.proposal_id })).toMatchObject({
      status: "held",
      question_count: 99,
    });
  });

  it("binds decisions to an authenticated private scope and checks access at the write boundary", async () => {
    const { context, inline, objects } = mappingHarness();
    const inspect = { operation: "inspect", source: inline("Value\n1") } as const;
    for (const bad of [
      { ...context, scope: "account/" + other },
      { ...context, actor: "" },
      { ...context, scope: "account/../organization" },
    ]) {
      await expect(reviewIngestionMapping(inspect, bad)).rejects.toThrow();
    }
    expect(objects.size).toBe(0);
    const { source_id } = await reviewIngestionMapping(inspect, context);
    const { proposal_id } = await reviewIngestionMapping(
      {
        operation: "propose",
        source_id,
        target: { version: "v1", fields: [{ name: "value", type: "integer" }] },
      },
      context,
    );
    const { run_id } = await reviewIngestionMapping({ operation: "dry_run", proposal_id }, context);
    const size = objects.size;
    await expect(
      reviewIngestionMapping(
        { operation: "accept", run_id, reason: "Confirmed" },
        {
          ...context,
          recheck: async () => {
            throw new Error("Access denied");
          },
        },
      ),
    ).rejects.toThrow("Access denied");
    expect(objects.size).toBe(size);
    await expect(
      reviewIngestionMapping({ operation: "accept", run_id, reason: " " }, context),
    ).rejects.toThrow();
    await expect(
      reviewIngestionMapping({ operation: "accept", run_id, reason: "ok", actor: owner }, context),
    ).rejects.toThrow();
  });

  it("revises only a changed worksheet and retains the original approved contract and replay", async () => {
    const { inline, review } = mappingHarness();
    const book = (label: string) =>
      syntheticWorkbook({
        Detail: [["Intro"], ["SKU", label], ["001", 2]],
        Guide: [["Ignore"]],
        Check: [["Total", 2]],
      });
    const target = (version: string, header: string) => ({
      version,
      fields: [
        { name: "sku", type: "string", source: "SKU", evidence_ref: "Catalog" },
        { name: "count", type: "integer", source: "Qty", evidence_ref: "Packing list" },
      ],
      business_keys: ["sku"],
      workbook: {
        sheets: [
          { name: "Detail", role: "data", header_row: 2, columns: { [header]: "Qty" } },
          { name: "Check", role: "control", checks: [{ cell: "B1", field: "count" }] },
          { name: "Guide", role: "ignore", reason: "Instructions only" },
        ],
      },
    });
    const old = await review({ operation: "inspect", source: inline(book("Pieces"), "xlsx") });
    const draft = await review({
      operation: "propose",
      source_id: old.source_id,
      target: target("v1", "Pieces"),
    });
    expect(draft.matches[1].locations).toEqual([
      { source_sheet: "Detail", header_row: 2, source: "Pieces" },
    ]);
    const dry = await review({ operation: "dry_run", proposal_id: draft.proposal_id });
    const accepted = await review({
      operation: "accept",
      run_id: dry.run_id,
      reason: "Packing list",
    });
    const replay = { operation: "replay", acceptance_id: accepted.acceptance_id } as const;
    const before = await review(replay);
    const next = await review({ operation: "inspect", source: inline(book("Units"), "xlsx") });
    const held = await review({ ...replay, source_id: next.source_id });
    expect(held.status).toBe("held");
    expect(held.target).toEqual(draft.target);
    expect(held.previous.controls[0]).toMatchObject({ passed: true, actual: "2" });
    expect(held.drift).toEqual([
      { code: "COLUMN_ADDED", source: "Units", source_sheet: "Detail" },
      { code: "COLUMN_REMOVED", source: "Pieces", source_sheet: "Detail" },
    ]);
    expect(held.questions.every(q => q.field !== "sku")).toBe(true);
    await expect(
      review({ operation: "accept", run_id: held.run_id, reason: "No" }),
    ).rejects.toThrow("Mapping not eligible");
    const revised = await review({
      operation: "revise",
      run_id: held.run_id,
      target: target("v2", "Units"),
      reason: "Verified new heading",
    });
    expect(revised.source_id).toBe(next.source_id);
    const checked = await review({ operation: "dry_run", proposal_id: revised.proposal_id });
    expect(checked.status).toBe("eligible");
    const replacement = await review({
      operation: "accept",
      run_id: checked.run_id,
      reason: "Control agrees",
    });
    expect(replacement.contract_sha256).toBe(hashIngestionValue(revised.contract));
    expect(replacement.acceptance_id).not.toBe(accepted.acceptance_id);
    expect(
      await review({ operation: "replay", acceptance_id: replacement.acceptance_id }),
    ).toMatchObject({ status: "ready", rows_read: 1 });
    expect(await review(replay)).toEqual(before);
  });
});
