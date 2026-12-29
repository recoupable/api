import { z } from "zod";
import { hash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import type { QualificationOptions } from "./qualificationTypes.js";
import { check } from "./check.mjs";
import { fixture } from "./fixture.mjs";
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

export async function qualifyWorkbook({
  state,
  deployment,
  commit,
  recoveryJob,
  organization,
  query,
  key,
  outsider,
  http,
  readMcp,
  expectDenied,
  expectUnavailable,
}: QualificationOptions) {
  const body = await fixture(organization, deployment + "-inventory-" + state, state === "held");
  const readStatus = async (job_id: string) =>
    progress.parse((await http({ params: { ...query, job_id }, key, statuses: [200] })).body);
  if (recoveryJob !== undefined) {
    // Reproduce this fixture's canonical key before any mutation. Never start a fresh recovery job.
    const identity = {
      idempotency_key: body.idempotency_key,
      scope: "organization/" + organization.toLowerCase(),
    };
    check(
      state === "ready" && recoveryJob === hash("sha256", JSON.stringify(identity)),
      "Expected the recovery job for this preview, organization and inventory fixture",
    );
    const before = await readStatus(recoveryJob);
    check(
      before.job_id === recoveryJob &&
        before.status === "queued" &&
        before.gold_sha256 === null &&
        isDeepStrictEqual(before, await readMcp({ action: "read", job_id: recoveryJob })),
      "Expected the same queued recovery job on both transports",
    );
    console.log(
      JSON.stringify({ deployment, commit, job: recoveryJob, phase: "queued_before_replay" }),
    );
  }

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
  const mcpEvidence = await readMcp({ action: "read", job_id: first.job_id });
  verifyWorkbookReceipt({ state, first, body, evidence, mcpEvidence });
  await http({ params, key: outsider, statuses: [403] });
  await expectDenied({ action: "read", job_id: first.job_id });
  await verifyWorkbookPublication({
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
  });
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
}
