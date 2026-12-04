import supabase from "@/lib/supabase/serverClient";
import { getIngestionBucket } from "./getIngestionBucket";
import { INGESTION_MAX_ARTIFACT_BYTES } from "@/lib/ingestion/const";

/** Server-only private artifact read. Only an actual not-found response becomes null. */
export async function readIngestionObject(key: string): Promise<Uint8Array | null> {
  const bucket = await getIngestionBucket();
  const { data, error } = await supabase.storage.from(bucket).download(key);
  if (error) {
    if ("statusCode" in error && ["404", "NoSuchKey"].includes(String(error.statusCode)))
      return null;
    // The download SDK wraps non-success HTTP responses without decoding their JSON.
    const response = "originalError" in error ? error.originalError : undefined;
    if (response instanceof Response && [400, 404].includes(response.status)) {
      const body: unknown = await response.json().catch(() => null);
      if (body && typeof body === "object") {
        if ("code" in body && body.code === "NoSuchKey") return null;
        if ("statusCode" in body && body.statusCode === "NoSuchKey") return null;
        if (!("code" in body) && "statusCode" in body && String(body.statusCode) === "404")
          return null;
      }
    }
    console.error("[ingestion] storage read failed", {
      status:
        "statusCode" in error && /^\d{3}$/.test(String(error.statusCode))
          ? String(error.statusCode)
          : "unknown",
    });
    throw new Error("Ingestion storage read failed");
  }
  if (!data || data.size > INGESTION_MAX_ARTIFACT_BYTES)
    throw new Error("Ingestion object invalid");
  return new Uint8Array(await data.arrayBuffer());
}
