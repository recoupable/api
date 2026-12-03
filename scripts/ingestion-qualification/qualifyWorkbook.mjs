import { setTimeout as sleep } from "node:timers/promises";
import { check } from "./check.mjs";
import { fixture } from "./fixture.mjs";
import { verifyWorkbookReceipt } from "./verifyWorkbookReceipt.mjs";
import { verifyWorkbookPublication } from "./verifyWorkbookPublication.mjs";

export async function qualifyWorkbook({
  state,
  deployment,
  commit,
  organization,
  query,
  key,
  outsider,
  http,
  readMcp,
  expectDenied,
}) {
  const body = await fixture(organization, deployment + "-inventory-" + state, state === "held");
  const submit = async () => (await http({ key, body, statuses: [202] })).body;
  const first = await submit();
  const repeat = await submit();
  check(
    typeof first.job_id === "string" &&
      /^[a-f0-9]{64}$/.test(first.job_id) &&
      repeat.job_id === first.job_id &&
      first.dataset_id &&
      repeat.dataset_id === first.dataset_id,
    "Submission replay changed the job or dataset",
  );
  const params = { ...query, job_id: first.job_id };
  const deadline = Date.now() + 180000;
  let evidence;
  do {
    evidence = (await http({ params, key, statuses: [200] })).body;
    if (evidence.status !== "queued") break;
    await sleep(2000);
  } while (Date.now() < deadline);
  const mcpEvidence = await readMcp({ action: "read", job_id: first.job_id });
  verifyWorkbookReceipt({ state, body, evidence, mcpEvidence });
  await http({ params, key: outsider, statuses: [403] });
  await http({ params: { ...params, stage: "bronze" }, key: outsider, statuses: [403] });
  await expectDenied({ action: "read", job_id: first.job_id });
  await expectDenied({ action: "artifact", job_id: first.job_id, stage: "bronze" });
  await verifyWorkbookPublication({ state, body, first, readMcp, evidence, http, params, key });
  console.log(
    JSON.stringify({
      deployment,
      commit,
      state,
      job: first.job_id,
      source: evidence.source_sha256,
      contract: evidence.contract_sha256,
      gold: evidence.gold_sha256,
      engine: evidence.engine_version,
    }),
  );
}
