import { hashIngestionBytes } from "../hashIngestionBytes";
import { readIngestionManifest } from "../readIngestionManifest";
import { readIngestionCompletion } from "../readIngestionCompletion";
import { INGESTION_REVIEW_LIMIT } from "../const";
import { resolveIngestionSource } from "../resolveIngestionSource";
import { writeIngestionArtifact } from "../writeIngestionArtifact";
import { inspectIngestionSource } from "./inspectIngestionSource";
import type { MappingContext, ReviewStore } from "./mappingRecords";
import type { MappingRequest } from "./mappingRequestSchema";

/** Preserve original bytes privately without dispatching a job or registering a dataset. */
export async function captureMappingSource(
  { source, layout }: Extract<MappingRequest, { operation: "inspect" }>,
  context: MappingContext,
  records: ReviewStore,
) {
  const { store, scope, acquire, recheck } = context;
  async function input() {
    if (source.kind !== "job") return resolveIngestionSource(source, scope, acquire);
    const manifest = await readIngestionManifest(store, scope, source.job_id);
    const bytes = await store.read(manifest.bronze_key);
    if (!bytes || hashIngestionBytes(bytes) !== manifest.bronze_sha256)
      throw new Error("Original integrity check failed");
    const marker = await store.read(scope + "/" + source.job_id + "/result.json");
    const outcome = marker ? readIngestionCompletion(marker, manifest) : null;
    return {
      bytes,
      format: manifest.format,
      filename: manifest.filename,
      job: {
        job_id: source.job_id,
        contract: manifest.contract,
        status: outcome?.status ?? "queued",
        controls: outcome?.controls ?? [],
        issues: outcome?.issues.slice(0, INGESTION_REVIEW_LIMIT) ?? [],
        issue_count: outcome?.issue_count ?? 0,
      },
    };
  }
  const captured = await input();
  const { bytes, format, filename } = captured;
  const source_sha256 = hashIngestionBytes(bytes);
  const tables = await inspectIngestionSource(bytes, format, layout);
  if (source.kind !== "job") {
    await recheck?.();
    await writeIngestionArtifact(store, scope + "/originals/" + source_sha256, bytes);
  }
  const source_id = await records.write("source", {
    source_sha256,
    format,
    filename,
    ...(source.kind === "job" ? { job_id: source.job_id } : {}),
    ...(source.kind === "connector" ? { connector_id: source.connector_id } : {}),
  });
  return {
    source_id,
    source_sha256,
    format,
    tables,
    ...("job" in captured ? { job: captured.job } : {}),
  };
}
