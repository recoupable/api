import { describe, expect, it } from "vitest";
import { mappingHarness } from "./mappingHarness";
import { INGESTION_MAX_BYTES } from "../const";
import { hashIngestionBytes } from "../hashIngestionBytes";
import { ingestionSourceSchema } from "../ingestionSourceSchema";
import { mappingRecords } from "../mapping/mappingRecords";
import { mappingRequestSchema } from "../mapping/mappingRequestSchema";

describe("mapping request and receipt bounds", () => {
  it("rejects filenames that cannot be recorded and accepts complete Unicode characters", () => {
    const { inline } = mappingHarness();
    const source = inline("sample\n1");
    for (const filename of ["bad\0name", "bad\ud800", "\udc00.csv"])
      expect(ingestionSourceSchema.safeParse({ ...source, filename }).success).toBe(false);
    expect(ingestionSourceSchema.safeParse({ ...source, filename: "🌱.csv" }).success).toBe(true);
  });

  it("checks the decoded byte boundary even when the encoded lengths coincide", () => {
    const { inline } = mappingHarness();
    const full = inline(Buffer.alloc(INGESTION_MAX_BYTES));
    const oversized = inline(Buffer.alloc(INGESTION_MAX_BYTES + 1));
    expect(full.content_base64.length).toBe(oversized.content_base64.length);
    expect(ingestionSourceSchema.safeParse(full).success).toBe(true);
    expect(ingestionSourceSchema.safeParse(oversized).success).toBe(false);
  });

  it("rejects oversized repeated policy values before reading an original", async () => {
    const { review, deps } = mappingHarness();
    const request = {
      operation: "propose" as const,
      source_id: "a".repeat(64),
      target: {
        version: "1",
        fields: Array.from({ length: 6 }, (_, i) => ({
          name: "field_" + i,
          type: "string",
          allowed_values: Array.from({ length: 100 }, (_, n) => String(n).padStart(2000, "0")),
        })),
      },
    };
    expect(mappingRequestSchema.safeParse(request).success).toBe(false);
    await expect(review(request)).rejects.toThrow("Mapping record size limit");
    expect(deps.store.read).not.toHaveBeenCalled();
  });

  it("rejects malformed stored decisions even with a matching scope, kind and digest", async () => {
    const { objects, context } = mappingHarness();
    const bytes = Buffer.from(
      JSON.stringify({ schema_version: 1, scope: context.scope, kind: "acceptance", value: {} }),
    );
    const id = hashIngestionBytes(bytes);
    objects.set(context.scope + "/mappings/acceptance/" + id + ".json", bytes);
    await expect(mappingRecords(context).read("acceptance", id)).rejects.toThrow(
      "Mapping integrity check failed",
    );
  });
});
