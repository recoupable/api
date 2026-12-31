import { prepareCatalogStreamRunStep } from "./prepareCatalogStreamRunStep";
import { fetchCatalogStreamTrackStep } from "./fetchCatalogStreamTrackStep";
import { writeCatalogStreamTrackStep } from "./writeCatalogStreamTrackStep";
import { markCatalogStreamRunStep } from "./markCatalogStreamRunStep";

// Replayed step errors come from a different JS realm. Match only our adapter's
// terminal messages, never forward the error or treat a transient failure as shared.
function stepFailure(error: unknown) {
  if (typeof error !== "object" || error === null || !("message" in error)) return;
  const { message } = error;
  if (typeof message !== "string") return;
  if (message === "Catalog stream run revoked" || message === "Recording removed from catalog")
    return "cancelled";
  // Older histories recorded login timeouts as fatal step failures. Isolate that recording.
  if (message === "Luminate authentication unavailable (HTTP 408)") return;
  if (
    message === "Luminate is not configured" ||
    /^Luminate authentication unavailable \(HTTP \d+\)$/.test(message) ||
    /^Luminate recording unavailable \(HTTP (401|403)\)$/.test(message)
  )
    return "provider_authentication_failed";
}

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
        const failure = stepFailure(error);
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
    if (stepFailure(error) === "cancelled") {
      await markCatalogStreamRunStep(runId, "cancelled");
      return;
    }
    console.error("[catalogStreamsWorkflow] collection failed", { runId });
    await markCatalogStreamRunStep(runId, "failed", "collection_failed_or_revoked");
  }
}
