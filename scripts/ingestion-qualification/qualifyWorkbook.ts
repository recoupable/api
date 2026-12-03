import { z } from "zod";
import type { QualificationOptions } from "./qualificationTypes.js";
import { setTimeout as sleep } from "node:timers/promises";
import { check } from "./check.mjs";
import { fixture } from "./fixture.mjs";
import { verifyWorkbookReceipt } from "./verifyWorkbookReceipt.mjs";
import { verifyWorkbookPublication } from "./verifyWorkbookPublication.mjs";

const submitted = z.object({ job_id: z.string().regex(/^[a-f0-9]{64}$/), dataset_id: z.uuid() });
const progress = z.looseObject({ status: z.string() });
const completed = z.looseObject({
  status: z.enum(["ready", "held"]),
  engine_version: z.string(),
  source_sha256: z.string(),
  contract_sha256: z.string(),
  gold_sha256: z.string().nullable(),
});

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
}: QualificationOptions) {
  const body = await fixture(organization, deployment + "-inventory-" + state, state === "held");
  const submit = async () => submitted.parse((await http({ key, body, statuses: [202] })).body);
  const first = await submit();
  const repeat = await submit();
  check(
    repeat.job_id === first.job_id && repeat.dataset_id === first.dataset_id,
    "Submission replay changed the job or dataset",
  );
  const params = { ...query, job_id: first.job_id };
  const deadline = Date.now() + 180000;
  const readStatus = async () =>
    progress.parse((await http({ params, key, statuses: [200] })).body);
  let result = await readStatus();
  while (result.status === "queued" && Date.now() < deadline) {
    await sleep(2000);
    result = await readStatus();
  }
  const evidence = completed.parse(result);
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
