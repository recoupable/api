import type { z } from "zod";
import { INGESTION_MAX_ARTIFACT_BYTES } from "../const";
import { hashIngestionBytes } from "../hashIngestionBytes";
import { hashIngestionValue } from "../hashIngestionValue";
import type { ArtifactStore } from "../types";
import { writeIngestionArtifact } from "../writeIngestionArtifact";

/** Bind every immutable document to its scoped location. Treat corruption as an error, never a gap. */
export function createFeedStore(store: ArtifactStore, prefix: string) {
  const encode = (key: string, value: unknown) =>
    Buffer.from(JSON.stringify({ value, sha256: hashIngestionValue({ key, value }) }));
  const readBounded = async (key: string) => {
    const bytes = await store.read(key);
    if (bytes && bytes.byteLength > INGESTION_MAX_ARTIFACT_BYTES)
      throw new Error("Feed artifact size limit");
    return bytes;
  };
  return {
    async read<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
      const key = `${prefix}/${path}`;
      const bytes = await readBounded(key);
      if (!bytes) return null;
      try {
        const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        const value = schema.parse(doc.value);
        if (hashIngestionValue({ key, value }) === doc.sha256) return value;
      } catch {
        // Do not echo raw storage contents or validation errors.
      }
      throw new Error("Feed evidence integrity check failed");
    },
    claim(path: string, value: unknown) {
      const key = `${prefix}/${path}`;
      const bytes = encode(key, value);
      if (bytes.length > INGESTION_MAX_ARTIFACT_BYTES) throw new Error("Feed metadata size limit");
      return store.create(key, bytes);
    },
    write(path: string, value: unknown) {
      const key = `${prefix}/${path}`;
      return writeIngestionArtifact(store, key, encode(key, value));
    },
    async bytes(path: string, digest: string) {
      const bytes = await readBounded(`${prefix}/${path}`);
      if (bytes && hashIngestionBytes(bytes) !== digest)
        throw new Error("Feed artifact integrity check failed");
      return bytes;
    },
    stage(path: string, bytes: Uint8Array) {
      return writeIngestionArtifact(store, `${prefix}/${path}`, bytes);
    },
  };
}
