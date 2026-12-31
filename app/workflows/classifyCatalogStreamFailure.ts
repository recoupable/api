/** Replayed step errors cross JS realms. Recognize only known terminal messages. */
export function classifyCatalogStreamFailure(error: unknown) {
  if (typeof error !== "object" || error === null || !("message" in error)) return;
  const { message } = error;
  if (typeof message !== "string") return;
  if (message === "Catalog stream run revoked" || message === "Recording removed from catalog")
    return "cancelled";

  // Older histories recorded login timeouts as fatal step failures for that recording.
  const loginStatus = /^Luminate authentication unavailable \(HTTP (\d+)\)$/.exec(message)?.[1];
  if (
    message === "Luminate is not configured" ||
    (loginStatus && loginStatus !== "408") ||
    /^Luminate recording unavailable \(HTTP (401|403)\)$/.test(message)
  )
    return "provider_authentication_failed";
}
