import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import type { QualificationOptions } from "./qualificationTypes.js";
import { check } from "./check.mjs";
import { fixture } from "./fixture.mjs";
import { verifyQueuedRecovery } from "./verifyQueuedRecovery.mjs";
import { verifyWorkbookReceipt } from "./verifyWorkbookReceipt.mjs";
import { verifyWorkbookPublication } from "./verifyWorkbookPublication.mjs";

const jobId = z.string().regex(/^[a-f0-9]{64}$/);
const submitted = z.object({ job_id: jobId, dataset_id: z.uuid() });
const progress = z.looseObject({ job_id: jobId, status: z.string() });
const completed = progress.extend({
  status: z.enum(["ready", "held"]),
  engine_version: z.string(),
  source_sha256: z.string(),
  contract_sha256: z.string(),
  silver_sha256: z.string(),
  gold_sha256: z.string().nullable(),
});

export async function qualifyWorkbook(options: QualificationOptions) {
  const { state, deployment, commit, recoveryJob, organization, query, key, http } = options;
  const body = await fixture(organization, deployment + "-inventory-" + state, state === "held");
  const readStatus = async (job_id: string) =>
    progress.parse((await http({ params: { ...query, job_id }, key, statuses: [200] })).body);
  if (recoveryJob !== undefined)
    await verifyQueuedRecovery({ ...options, recoveryJob }, body.idempotency_key, readStatus);

  const submit = async () => (await http({ key, body, statuses: [202] })).body;
  const first = submitted.parse(await submit());
  check(
    recoveryJob === undefined || recoveryJob === first.job_id,
    "Submission changed the recovery job",
  );
  console.log(
    JSON.stringify({
      deployment,
      commit,
      job: first.job_id,
      dataset: first.dataset_id,
      phase: "submitted",
    }),
  );
  check(
    isDeepStrictEqual(submitted.parse(await submit()), first),
    "Submission replay changed the job or dataset",
  );
  const params = { ...query, job_id: first.job_id };
  const deadline = Date.now() + 180000;
  let result = await readStatus(first.job_id);
  while (result.status === "queued" && Date.now() < deadline) {
    check(result.job_id === first.job_id, "Polling returned another job");
    await sleep(2000);
    result = await readStatus(first.job_id);
  }
  check(
    result.status !== "queued",
    "Job still queued. Check worker history and the dispatch lease before replay.",
  );
  const evidence = completed.parse(result);
  check(
    isDeepStrictEqual(await submit(), { ...evidence, dataset_id: first.dataset_id }),
    "Completed replay changed the receipt or dataset",
  );
  const mcpEvidence = await options.readMcp({ action: "read", job_id: first.job_id });
  verifyWorkbookReceipt({ state, first, body, evidence, mcpEvidence });
  await http({ params, key: options.outsider, statuses: [403] });
  await options.expectDenied({ action: "read", job_id: first.job_id });
  await verifyWorkbookPublication({ ...options, body, first, evidence, params });
  console.log(
    JSON.stringify({
      deployment,
      commit,
      phase: "verified",
      state,
      job: first.job_id,
      dataset: first.dataset_id,
      source: evidence.source_sha256,
      contract: evidence.contract_sha256,
      silver: evidence.silver_sha256,
      gold: evidence.gold_sha256,
      engine: evidence.engine_version,
    }),
  );
  return evidence;
}
