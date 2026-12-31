import { isDeepStrictEqual } from "node:util";
import { runPackCommand } from "@/lib/supabase/release_pack_jobs/runPackCommand";
import { producePackAsset } from "@/lib/content/packs/producePackAsset";
import { createPackProductionServices } from "@/lib/content/packs/createPackProductionServices";
import { assertPackRecovery } from "@/lib/content/packs/assertPackRecovery";
import { isPackAssetUsable } from "@/lib/content/packs/isPackAssetUsable";
import type { PackActor, PackJob } from "@/lib/content/packs/packTypes";
export async function producePackAssetStep(
  actor: PackActor,
  job: PackJob,
  assetId: string,
  resume = false,
) {
  "use step";
  const claim = resume
    ? await runPackCommand(actor, "read", job.id)
    : await runPackCommand(actor, "claim", job.id, { asset_id: assetId });
  const asset = resume ? claim.assets.find(a => a.id === assetId) : claim.asset;
  if (!asset || (!resume && !claim.claimed)) return;
  const sameRun = (current: PackJob) =>
    current.id === job.id &&
    current.owner_id === job.owner_id &&
    current.revision === job.revision &&
    current.workflow_run_id === job.workflow_run_id &&
    current.quote?.id === job.quote?.id;
  if (
    resume &&
    (!sameRun(claim.job) ||
      claim.job.status !== "running" ||
      asset.status !== "running" ||
      asset.job_id !== job.id)
  )
    return;
  if (resume || asset.provider_state.inspection !== undefined) assertPackRecovery(job, asset);
  const services = createPackProductionServices(actor, job, asset);
  let savingReview = asset.provider_state.inspection !== undefined;
  try {
    await producePackAsset(job, asset, {
      ...services,
      phase: (name, value) => {
        if (name === "inspection") savingReview = true;
        return services.phase(name, value);
      },
    });
  } catch (error) {
    // A lost acknowledgement is not an inspection failure. Never issue a competing
    // finish. Settlement preserves submitted running attempts as uncertain.
    if (savingReview) {
      const saved = await runPackCommand(actor, "read", job.id);
      const recorded = saved.assets.find(
        a => a.id === assetId && a.job_id === job.id && a.attempt === asset.attempt,
      );
      if (
        recorded &&
        sameRun(saved.job) &&
        recorded.credits === asset.credits &&
        recorded.billed_credits === asset.credits &&
        isDeepStrictEqual(recorded.provider_state, asset.provider_state) &&
        isDeepStrictEqual(recorded.qa, asset.provider_state.inspection) &&
        recorded.caption === asset.provider_state.caption &&
        isDeepStrictEqual(
          recorded.files,
          (asset.provider_state.composition as { files?: unknown })?.files,
        ) &&
        (isPackAssetUsable(recorded) ||
          (recorded.status === "failed" && recorded.qa?.passed === false))
      )
        return;
      throw error;
    }
    const message = error instanceof Error ? error.message : "Asset generation failed";
    const uncertain = Object.entries(asset.provider_state).some(
      ([key, value]) =>
        key.includes("submission") && (value as { state?: string }).state !== "complete",
    );
    await runPackCommand(actor, "finish_asset", job.id, {
      asset_id: assetId,
      status: uncertain ? "uncertain" : "failed",
      files:
        (asset.provider_state.composition &&
          (asset.provider_state.composition as { files: unknown }).files) ||
        [],
      error: message,
    });
  }
}
producePackAssetStep.maxRetries = 0;
