import { prepareCatalogStreamRunStep } from "./prepareCatalogStreamRunStep";
import { fetchCatalogStreamTrackStep } from "./fetchCatalogStreamTrackStep";
import { writeCatalogStreamTrackStep } from "./writeCatalogStreamTrackStep";
import { markCatalogStreamRunStep } from "./markCatalogStreamRunStep";
import { classifyCatalogStreamFailure } from "./classifyCatalogStreamFailure";

/** Durable daily catalog collection. Fetch failures are isolated; persistence failures fail the run. */
export async function catalogStreamsWorkflow(runId: string) {
  "use workflow";
  try {
    const page = await prepareCatalogStreamRunStep(runId);
    let incomplete = false;
    let failedFetches = 0;
    for (const song of page.songs) {
      let result: Awaited<ReturnType<typeof fetchCatalogStreamTrackStep>> | { state: "failed" };
      try {
        result = await fetchCatalogStreamTrackStep(runId, song.isrc);
      } catch (error) {
        const failure = classifyCatalogStreamFailure(error);
        if (failure === "cancelled") {
          await markCatalogStreamRunStep(runId, "cancelled");
          return;
        }
        if (failure === "provider_authentication_failed") {
          await markCatalogStreamRunStep(runId, "failed", failure);
          return;
        }
        failedFetches++;
        result = { state: "failed" };
      }
      incomplete ||= result.state !== "complete";
      if (!(await writeCatalogStreamTrackStep(runId, song.isrc, result))) {
        await markCatalogStreamRunStep(runId, "cancelled");
        return;
      }
    }
    if (failedFetches > 0 && failedFetches === page.songs.length) {
      await markCatalogStreamRunStep(runId, "failed", "collection_failed_or_revoked");
      return;
    }
    await markCatalogStreamRunStep(runId, incomplete ? "partial" : "complete");
  } catch (error) {
    if (classifyCatalogStreamFailure(error) === "cancelled") {
      await markCatalogStreamRunStep(runId, "cancelled");
      return;
    }
    console.error("[catalogStreamsWorkflow] collection failed", { runId });
    await markCatalogStreamRunStep(runId, "failed", "collection_failed_or_revoked");
  }
}
