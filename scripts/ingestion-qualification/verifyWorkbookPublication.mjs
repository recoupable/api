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
}) {
  if (state === "ready") {
    const { artifact } = await readMcp({
      action: "artifact",
      job_id: first.job_id,
      stage: "gold",
    });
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
    const page = await readMcp({
      action: "records",
      dataset_id: first.dataset_id,
      job_id: first.job_id,
    });
    check(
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
        evidence.controls.some(c => c.expected === "11" && c.actual === "10" && !c.passed),
      "Unbalanced input did not hold the output",
    );
    await http({ params: { ...params, stage: "gold" }, key, statuses: [409] });
    await http({
      params: { ...params, action: "records", dataset_id: first.dataset_id },
      key,
      statuses: [409],
    });
  }
}
