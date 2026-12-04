import { hash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { check } from "./check.mjs";
import { contract, statement } from "./royaltyFixture.ts";

export async function qualifyRoyalty({
  deployment,
  commit,
  organization,
  query,
  key,
  http,
  readMcp,
  outsider,
  expectDenied,
}) {
  const body = {
    action: "create",
    organization_id: organization,
    idempotency_key: deployment + "-synthetic-royalty-1",
    source: {
      kind: "inline",
      format: "xlsx",
      filename: "synthetic-royalty-statement.xlsx",
      content_base64: Buffer.from(statement).toString("base64"),
    },
    contract,
  };
  const { job_id } = (await http({ key, body, statuses: [202] })).body;
  check(typeof job_id === "string" && /^[a-f0-9]{64}$/.test(job_id), "HTTP returned no job ID");

  const params = { ...query, job_id };
  const deadline = Date.now() + 180000;
  let receipt;
  do {
    receipt = (await http({ params, key, statuses: [200] })).body;
    if (receipt.status !== "queued") break;
    await sleep(2000);
  } while (Date.now() < deadline);

  check(
    receipt.status === "ready" &&
      receipt.rows_read === 2 &&
      receipt.source_sha256 === hash("sha256", statement) &&
      receipt.controls.some(
        c =>
          c.field === "amount" &&
          c.actual === "100" &&
          c.expected === "100.00" &&
          c.source_sheet === "Summary" &&
          c.source_cell === "B2" &&
          c.passed,
      ),
    "The completed royalty job must reconcile both detail tabs to the source statement",
  );
  check(
    isDeepStrictEqual(await readMcp({ action: "read", job_id }), receipt),
    "MCP returned a different completion receipt",
  );
  await http({ params, key: outsider, statuses: [403] });
  await expectDenied({ action: "read", job_id });
  const { artifact } = await readMcp({ action: "artifact", job_id, stage: "gold" });
  check(
    artifact.contract_version === contract.version &&
      hash("sha256", JSON.stringify(artifact)) === receipt.gold_sha256 &&
      isDeepStrictEqual(artifact.records, [
        { account: "001", line: "D-01", amount: "90.004" },
        { account: "001", line: "P-01", amount: "9.996" },
      ]),
    "MCP royalty output differs from the expected reconciled records",
  );
  console.log(
    JSON.stringify({
      deployment,
      commit,
      job: job_id,
      source: receipt.source_sha256,
      gold: receipt.gold_sha256,
      engine: receipt.engine_version,
    }),
  );
}
