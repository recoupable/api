import type { z } from "zod";
import { INGESTION_MAX_BYTES } from "./const";
import type { ingestionSourceSchema } from "./ingestionSourceSchema";
import type { IngestionDependencies } from "./types";

/** Decode one canonical inline source or acquire it through a scope-bound connector. */
export async function resolveIngestionSource(
  source: z.infer<typeof ingestionSourceSchema>,
  scope: string,
  acquire?: IngestionDependencies["acquire"],
) {
  if (source.kind === "connector" && !acquire) throw new Error("Source connector unavailable");
  const input =
    source.kind === "inline"
      ? {
          bytes: Buffer.from(source.content_base64, "base64"),
          format: source.format,
          filename: source.filename,
        }
      : await acquire!(scope, source.connector_id);
  if (!input.bytes.length || input.bytes.length > INGESTION_MAX_BYTES)
    throw new Error("Source size limit");
  if (
    source.kind === "inline" &&
    Buffer.from(input.bytes).toString("base64") !== source.content_base64
  )
    throw new Error("Invalid base64");
  return input;
}
