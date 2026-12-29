import { hashIngestionBytes } from "../hashIngestionBytes";
import { INGESTION_MAX_BYTES } from "../const";
import type { MappingContext, ReviewStore } from "./mappingRecords";

/** Never reacquire a mutable connector when reviewing an immutable snapshot. */
export async function readMappingSource(context: MappingContext, records: ReviewStore, id: string) {
  const source = await records.read("source", id);
  const bytes = await context.store.read(context.scope + "/originals/" + source.source_sha256);
  if (
    !bytes ||
    bytes.length > INGESTION_MAX_BYTES ||
    hashIngestionBytes(bytes) !== source.source_sha256
  )
    throw new Error("Original integrity check failed");
  return { ...source, bytes };
}
