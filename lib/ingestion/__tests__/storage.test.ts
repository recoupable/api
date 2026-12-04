import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readIngestionObject } from "@/lib/supabase/storage/readIngestionObject";
import { createIngestionObject } from "@/lib/supabase/storage/createIngestionObject";
const mocks = vi.hoisted(() => ({
  bucket: vi.fn(),
  download: vi.fn(),
  upload: vi.fn(),
  from: vi.fn(),
}));
vi.mock("@/lib/supabase/serverClient", () => ({
  default: { storage: { getBucket: mocks.bucket, from: mocks.from } },
}));
describe("private artifact storage", () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("INGESTION_STORAGE_BUCKET", "recoup-ingestion");
    mocks.from.mockReturnValue({ download: mocks.download, upload: mocks.upload });
    mocks.bucket.mockResolvedValue({
      data: { public: false, file_size_limit: 16 * 1024 * 1024 },
      error: null,
    });
  });
  it("refuses public buckets before any data transfer", async () => {
    mocks.bucket.mockResolvedValue({ data: { public: true }, error: null });
    await expect(readIngestionObject("key")).rejects.toThrow("Private ingestion storage required");
    await expect(createIngestionObject("key", Buffer.from("private"))).rejects.toThrow(
      "Private ingestion storage required",
    );
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("fails closed when bucket privacy metadata is absent", async () => {
    mocks.bucket.mockResolvedValue({ data: { file_size_limit: 16 * 1024 * 1024 }, error: null });
    await expect(readIngestionObject("key")).rejects.toThrow("Private ingestion storage required");
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("refuses missing or mismatched bucket size limits before transferring data", async () => {
    for (const file_size_limit of [undefined, 1024, 32 * 1024 * 1024]) {
      mocks.bucket.mockResolvedValue({ data: { public: false, file_size_limit }, error: null });
      await expect(readIngestionObject("key")).rejects.toThrow(
        "Ingestion bucket size limit required",
      );
    }
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("distinguishes missing objects from denied or unavailable reads", async () => {
    mocks.download.mockResolvedValue({ error: { statusCode: "404" } });
    expect(await readIngestionObject("key")).toBeNull();
    mocks.download.mockResolvedValue({ error: { status: 400, statusCode: "NoSuchKey" } });
    expect(await readIngestionObject("key")).toBeNull();
    mocks.download.mockResolvedValue({
      error: {
        originalError: Response.json(
          { statusCode: "404", code: "NoSuchKey", error: "not_found" },
          { status: 400 },
        ),
      },
    });
    expect(await readIngestionObject("key")).toBeNull();
    mocks.download.mockResolvedValue({
      error: {
        originalError: Response.json({ code: "AccessDenied" }, { status: 400 }),
      },
    });
    await expect(readIngestionObject("key")).rejects.toThrow("Ingestion storage read failed");
    mocks.download.mockResolvedValue({
      error: { originalError: Response.json({ statusCode: "404" }, { status: 404 }) },
    });
    expect(await readIngestionObject("key")).toBeNull();
    for (const statusCode of ["403", "500", "AccessDenied", "NoSuchBucket"]) {
      mocks.download.mockResolvedValue({ error: { statusCode } });
      await expect(readIngestionObject("key")).rejects.toThrow();
    }
  });
  it("uses atomic create-only writes and accepts only conflicts as existing objects", async () => {
    mocks.upload.mockResolvedValue({ error: null });
    expect(await createIngestionObject("key", Buffer.from("data"))).toBe(true);
    expect(mocks.upload.mock.calls[0][2].upsert).toBe(false);
    mocks.upload.mockResolvedValue({ error: { statusCode: "409" } });
    expect(await createIngestionObject("key", Buffer.from("data"))).toBe(false);
    mocks.upload.mockResolvedValue({ error: { statusCode: "403" } });
    await expect(createIngestionObject("key", Buffer.from("data"))).rejects.toThrow();
  });
});
