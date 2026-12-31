import { createHash, randomUUID } from "node:crypto";
import { link, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it } from "vitest";
import { INGESTION_MAX_BYTES, INGESTION_MAX_ROWS } from "../const";
import { createIngestionFeed } from "../feeds/createIngestionFeed";
import type { ArtifactStore } from "../types";

// A second domain, generated independently of the weather fixtures. No all-pages buffer or row array.
const recordsPerPage = 512;
const pages = 48;
const stoppedAt = 12;
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

function inventoryPage(page: number) {
  const lines = Array.from({ length: recordsPerPage }, (_, row) =>
    JSON.stringify({
      sku: String(page * recordsPerPage + row).padStart(7, "0"),
      qty: 3,
      note: "q".repeat(400),
    }),
  );
  return Buffer.from(lines.join("\n") + "\n");
}

function manifest() {
  const source = createHash("sha256");
  const descriptors = Array.from({ length: pages }, (_, page) => {
    const bytes = inventoryPage(page);
    source.update(bytes);
    return { bytes: bytes.length, sha256: sha256(bytes) };
  });
  return {
    feed_id: "inventory",
    source_id: "stockroom",
    period: "2026-01-01",
    kind: "data",
    revision: 1,
    source_version: "export-54",
    pages: descriptors,
    expected_rows: pages * recordsPerPage,
    source_sha256: source.digest("hex"),
  };
}

it("resumes a large disk-backed delivery under page, row and memory budgets", async () => {
  const root = await mkdtemp(join(tmpdir(), "ingestion-feed-"));
  try {
    const event = manifest();
    const total = event.pages.reduce((sum, desc) => sum + desc.bytes, 0);
    const baseline = process.memoryUsage();
    let heap = baseline.heapUsed,
      buffers = baseline.arrayBuffers,
      largestWrite = 0;
    let completed = 0,
      loaded = 0,
      inFlight = 0,
      maxConcurrent = 0;
    const sample = () => {
      const memory = process.memoryUsage();
      heap = Math.max(heap, memory.heapUsed);
      buffers = Math.max(buffers, memory.arrayBuffers);
    };
    // A new adapter sees only atomically completed files in the same private directory.
    function reopen() {
      const store: ArtifactStore = {
        async read(key) {
          try {
            return await readFile(join(root, sha256(key)));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw error;
          }
        },
        async create(key, bytes) {
          sample();
          largestWrite = Math.max(largestWrite, bytes.byteLength);
          const staging = join(root, randomUUID());
          await writeFile(staging, bytes, { flag: "wx", mode: 0o600 });
          try {
            await link(staging, join(root, sha256(key)));
            if (key.endsWith("/checkpoint.json")) completed++;
            return true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
            throw error;
          } finally {
            await unlink(staging);
          }
        },
      };
      return createIngestionFeed(
        {
          store,
          authorize: async id => `account/${id}`,
          now: () => new Date("2026-01-04T00:00:00Z"),
        },
        "99999999-9999-4999-8999-999999999999",
      );
    }

    const adapter = reopen();
    const config = await adapter.register({
      feed_id: event.feed_id,
      source_id: event.source_id,
      delivery: "event",
      format: "jsonl",
      starts_on: event.period,
      cadence: "daily",
      due_hour_utc: 4,
      missing_after_hours: 2,
      lookback_periods: 1,
      contract: {
        version: "stock-v1",
        fields: [
          { name: "sku", source: "sku", type: "string" },
          { name: "units", source: "qty", type: "integer" },
        ],
        ignored_columns: ["note"],
        business_keys: ["sku"],
        controls: [{ field: "units", expected: String(event.expected_rows * 3) }],
      },
    });
    const load = async ({ page }: { page: number }) => {
      maxConcurrent = Math.max(maxConcurrent, ++inFlight);
      await setImmediate();
      if (completed !== page || loaded !== page) throw new Error("Unexpected page request");
      loaded++;
      inFlight--;
      return inventoryPage(page);
    };
    const stopped = await adapter.onDelivery(event, request => {
      if (request.page === stoppedAt) throw new Error("Simulated interrupted source");
      return load(request);
    });
    expect(stopped).toMatchObject({
      status: "held",
      latest: { pages_completed: stoppedAt },
      accepted: null,
    });
    const key = { feed_id: event.feed_id, period: event.period, revision: event.revision };
    const ready = await reopen().resume(key, load);
    expect(ready).toMatchObject({
      status: "accepted",
      accepted: {
        actual_sha256: event.source_sha256,
        rows: event.expected_rows,
        pages_completed: pages,
      },
    });
    expect(completed).toBe(pages);
    expect(loaded).toBe(pages);
    expect(maxConcurrent).toBe(1);
    expect(largestWrite).toBeLessThanOrEqual(config.limits.page_bytes);
    expect(total).toBeGreaterThan(INGESTION_MAX_BYTES);
    expect(event.expected_rows).toBeGreaterThan(INGESTION_MAX_ROWS);
    const readback = reopen();
    const source = createHash("sha256");
    let rows = 0;
    for (let page = 0; page < pages; page++) {
      source.update(await readback.readPage({ ...key, stage: "bronze", page }));
      const gold = await readback.readPage({ ...key, stage: "gold", page });
      const { records } = JSON.parse(Buffer.from(gold).toString());
      const expected = Array.from({ length: recordsPerPage }, (_, row) => ({
        sku: String(page * recordsPerPage + row).padStart(7, "0"),
        units: "3",
      }));
      expect(records).toStrictEqual(expected);
      rows += records.length;
      sample();
    }
    expect(rows).toBe(event.expected_rows);
    expect(source.digest("hex")).toBe(event.source_sha256);
    if (process.env.FEED_MEMORY_REPORT === "1") {
      console.log(
        JSON.stringify({
          source_bytes: total,
          rows,
          pages,
          max_in_flight: maxConcurrent,
          largest_write_bytes: largestWrite,
          baseline_heap_bytes: baseline.heapUsed,
          sampled_peak_heap_bytes: heap,
          sampled_peak_array_buffer_bytes: buffers,
          process_max_rss_kib: process.resourceUsage().maxRSS,
        }),
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
