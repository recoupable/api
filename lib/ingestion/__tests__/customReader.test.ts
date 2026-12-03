import { it, expect, vi } from "vitest";
import { ingestionContractSchema } from "../schemas";
import { runIngestionPipeline } from "../runIngestionPipeline";
import { INGESTION_MAX_BYTES } from "../const";
const contract = ingestionContractSchema.parse({
  version: "temp",
  fields: [{ name: "degrees", type: "decimal", source: "Degrees" }],
  controls: [{ field: "degrees", expected: "19.5" }],
});
const rows = [{ source_row: 1, values: { Degrees: "19.5" } }];
it("a trusted local reader shares the same normalization, evidence, controls and limits", async () => {
  const read = vi.fn(() => rows);
  const reader = { id: "thermometer", version: "1.0.0", read };
  const result = await runIngestionPipeline(new Uint8Array([42]), reader, contract);
  expect(result.gold).toMatchObject({
    engine_version: "1/thermometer@1.0.0",
    records: [{ degrees: "19.5" }],
  });
  expect(result.controls[0].passed).toBe(true);
  expect(
    await runIngestionPipeline(new Uint8Array(INGESTION_MAX_BYTES + 1), reader, contract),
  ).toMatchObject({ status: "rejected" });
  expect(read).toHaveBeenCalledTimes(1);
  expect(
    await runIngestionPipeline(
      new Uint8Array([42]),
      { ...reader, read: () => [{ source_row: 1, values: { Degrees: "20" } }] },
      contract,
    ),
  ).toMatchObject({ status: "held", gold: null });
});
it("rejects reserved, unversioned or malformed reader output", async () => {
  for (const extension of [
    { id: "csv" },
    { version: "" },
    { read: () => [{ source_row: 0, values: { Degrees: "19.5" } }] },
  ]) {
    const descriptor = { id: "sensor-log", version: "1", read: () => rows, ...extension };
    expect(await runIngestionPipeline(new Uint8Array([42]), descriptor, contract)).toMatchObject({
      status: "rejected",
      gold: null,
    });
  }
});
