import { check } from "./check.mjs";

export function parseQualificationArguments(args) {
  const [mode, deployment, commit, recoveryJob, ...extra] = args;
  check(
    ["check", "run", "royalty", "recover"].includes(mode) &&
      deployment &&
      commit &&
      !extra.length &&
      (mode === "recover" ? /^[a-f0-9]{64}$/.test(recoveryJob ?? "") : recoveryJob === undefined),
    "Usage: node scripts/ingestion-qualification/run.mjs <check|run|royalty|recover> <deployment ID> <commit SHA> [queued inventory job ID for recover]",
  );
  return { mode, deployment, commit, recoveryJob };
}
