import { check } from "./check.mjs";
import { connectIngestionMcp } from "./connectIngestionMcp.mjs";
import { qualifyRoyalty } from "./qualifyRoyalty.mjs";
import { qualifyWorkbook } from "./qualifyWorkbook.ts";
import { requestIngestionHttp } from "./requestIngestionHttp.mjs";
import { resolvePreview } from "./resolvePreview.mjs";

async function main() {
  const [mode, deployment, commit, recoveryJob, ...extra] = process.argv.slice(2);
  check(
    ["check", "run", "royalty", "recover"].includes(mode) &&
      deployment &&
      commit &&
      !extra.length &&
      (mode === "recover" ? /^[a-f0-9]{64}$/.test(recoveryJob ?? "") : !recoveryJob),
    "Usage: node scripts/ingestion-qualification/run.mjs <check|run|royalty|recover> <deployment ID> <commit SHA> [queued inventory job ID for recover]",
  );
  const origin = resolvePreview(deployment, commit);
  const previewHeaders = {};
  if (process.env.INGESTION_QUALIFICATION_VERCEL_BYPASS)
    previewHeaders["x-vercel-protection-bypass"] =
      process.env.INGESTION_QUALIFICATION_VERCEL_BYPASS;
  const http = args => requestIngestionHttp(origin, previewHeaders, args);
  const probe = await http({ statuses: [401, 404] });
  const disabled = probe.status === 404;
  check(
    disabled
      ? probe.body.error === "Ingestion unavailable"
      : probe.body.error === "Exactly one of x-api-key or Authorization must be provided",
    "The deployment did not return the API ingestion gate",
  );
  console.log(
    JSON.stringify({ deployment, commit, gate: disabled ? "disabled" : "authentication_required" }),
  );
  if (mode === "check") return;
  check(!disabled, "Enable only the isolated qualification preview before running synthetic jobs");

  const organization = process.env.INGESTION_QUALIFICATION_ORG;
  const key = process.env.INGESTION_QUALIFICATION_MEMBER_KEY;
  const outsider = process.env.INGESTION_QUALIFICATION_NONMEMBER_KEY;
  check(
    organization && key && outsider && key !== outsider,
    "Set a synthetic organization and two distinct ordinary-account API keys",
  );
  const query = { organization_id: organization };
  await http({
    params: { ...query, action: "datasets", limit: 1 },
    key: outsider,
    statuses: [403],
  });
  const member = await connectIngestionMcp(origin, previewHeaders, key, query);
  try {
    const nonmember = await connectIngestionMcp(origin, previewHeaders, outsider, query);
    try {
      await member.read({ action: "datasets", limit: 1 });
      await nonmember.expectUnavailable({ action: "datasets", limit: 1 });
      if (mode === "royalty") {
        await qualifyRoyalty({
          deployment,
          commit,
          organization,
          query,
          key,
          http,
          readMcp: member.read,
          outsider,
          expectDenied: nonmember.expectUnavailable,
        });
        return;
      }
      for (const state of mode === "recover" ? ["ready"] : ["ready", "held"]) {
        await qualifyWorkbook({
          state,
          recoveryJob,
          deployment,
          commit,
          organization,
          query,
          key,
          outsider,
          http,
          readMcp: member.read,
          expectDenied: nonmember.expectUnavailable,
          expectUnavailable: member.expectUnavailable,
        });
      }
    } finally {
      await nonmember.close();
    }
  } finally {
    await member.close();
  }
}
main().catch(error => {
  // Print local qualification failures only. Third-party errors can contain request details.
  const message =
    error instanceof Error && error.code === "INGESTION_CHECK_FAILED"
      ? error.message
      : "Preview qualification failed. Inspect the deployment, access and operator configuration.";
  console.error(message);
  process.exitCode = 1;
});
