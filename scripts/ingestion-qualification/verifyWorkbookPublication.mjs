import { hash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { check } from "./check.mjs";
import { createWorkbookReadback } from "./createWorkbookReadback.mjs";
import { expected } from "./fixture.mjs";

export async function verifyWorkbookPublication(options) {
  const { state, body, first, evidence } = options;
  const { job_id, dataset_id } = first;
  const read = createWorkbookReadback(options);
  const bronze = await read({ action: "artifact", job_id, stage: "bronze" });
  check(
    bronze.source_sha256 === evidence.source_sha256 &&
      bronze.content_base64 === body.source.content_base64 &&
      bronze.filename === body.source.filename &&
      bronze.format === body.source.format,
    "Stored original differs from the submitted workbook",
  );
  const silver = await read({ action: "artifact", job_id, stage: "silver" });
  check(
    hash("sha256", JSON.stringify(silver)) === evidence.silver_sha256 &&
      isDeepStrictEqual(
        silver.records.map(({ source_sheet, source_row, values }) => [
          source_sheet,
          source_row,
          values,
        ]),
        [
          ["North", 2, expected[0]],
          ["South", 2, expected[1]],
        ],
      ),
    "Silver digest, source coordinates or rows differ from the expected fixture",
  );
  const list = await read({ action: "imports", dataset_id, limit: 2 });
  const entry = list.imports[0];
  check(
    list.imports.length === 1 &&
      list.next_after === null &&
      entry.job_id === job_id &&
      entry.dataset_id === dataset_id &&
      entry.status === state &&
      entry.filename === body.source.filename &&
      entry.format === body.source.format &&
      // The current imports projection omits these result fields. Compare any it returns.
      ["engine_version", "contract_sha256", "silver_sha256"].every(
        field => !Object.hasOwn(entry, field) || entry[field] === evidence[field],
      ) &&
      entry.source_sha256 === evidence.source_sha256 &&
      entry.gold_sha256 === evidence.gold_sha256 &&
      entry.rows_read === evidence.rows_read &&
      entry.rows_output === evidence.rows_output,
    "Expected exactly one import matching the completed receipt",
  );

  const artifact = await read({ action: "artifact", job_id, stage: "gold" }, state === "held");
  const page = await read({ action: "records", dataset_id, job_id }, state === "held");
  if (state === "ready") {
    check(
      artifact.contract_version === body.contract.version &&
        artifact.engine_version === "2" &&
        isDeepStrictEqual(
          artifact.field_types,
          Object.fromEntries(body.contract.fields.map(({ name, type }) => [name, type])),
        ) &&
        isDeepStrictEqual(artifact.records, expected) &&
        hash("sha256", JSON.stringify(artifact)) === evidence.gold_sha256,
      "Gold digest, contract version, field types or rows differ from the expected fixture",
    );
    check(
      page.job_id === job_id &&
        page.dataset_id === dataset_id &&
        isDeepStrictEqual(page.field_types, artifact.field_types) &&
        isDeepStrictEqual(
          page.records,
          expected.map((record, i) => ({ row_number: i + 1, record })),
        ) &&
        page.gold_sha256 === evidence.gold_sha256 &&
        page.next_after === null,
      "Catalog readback differs from gold",
    );
  } else {
    check(
      evidence.rows_output === 0 &&
        evidence.gold_sha256 === null &&
        evidence.controls.some(
          c => c.field === "units" && c.expected === "11" && c.actual === "10" && !c.passed,
        ),
      "Unbalanced input did not hold the output",
    );
  }
}
