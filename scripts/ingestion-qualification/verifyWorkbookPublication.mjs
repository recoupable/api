import { hash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { check } from "./check.mjs";
import { expected } from "./fixture.mjs";

export async function verifyWorkbookPublication({
  state,
  body,
  first,
  readMcp,
  evidence,
  http,
  params,
  key,
  outsider,
  expectDenied,
  expectUnavailable,
}) {
  const { job_id, dataset_id } = first;
  const read = async (args, heldOutput = false) => {
    const request =
      args.action === "artifact"
        ? { ...params, stage: args.stage }
        : { organization_id: params.organization_id, ...args };
    await http({ params: request, key: outsider, statuses: [403] });
    await expectDenied(args);
    if (heldOutput) {
      await http({ params: request, key, statuses: [409] });
      await expectUnavailable(args);
      return;
    }
    const response = await http({ params: request, key, statuses: [200] });
    const result = await readMcp(args);
    check(isDeepStrictEqual(result, response.body), "HTTP and MCP readback differ");
    if (args.action === "artifact") {
      check(result.job_id === job_id && result.stage === args.stage, "Wrong artifact job or stage");
      return result.artifact;
    }
    return result;
  };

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
