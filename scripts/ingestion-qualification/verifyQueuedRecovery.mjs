import { hash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { check } from "./check.mjs";

export async function verifyQueuedRecovery(
  { state, deployment, commit, recoveryJob, organization, readMcp },
  idempotencyKey,
  readStatus,
) {
  // Reproduce this fixture's canonical key before any mutation. Never start a fresh recovery job.
  const identity = {
    idempotency_key: idempotencyKey,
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
