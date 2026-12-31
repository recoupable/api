# Recurring JSONL feeds

`createIngestionFeed` is an internal Node adapter for a watched delivery callback and an explicit backfill. Both paths use the same scoped registration, immutable receipts, page checkpoints and [portable ingestion engine](../portableIngestion.ts). Call it on demand. This module starts no listener, subscription, schedule or worker. It adds no HTTP or MCP actions, catalog writes or external deliveries.

## Try it locally

```sh
FEED_MEMORY_REPORT=1 NODE_OPTIONS=--max-old-space-size=192 pnpm exec vitest run lib/ingestion/__tests__/feed --pool threads --minWorkers 1 --maxWorkers 1 --no-file-parallelism
```

The [weather examples](../__tests__/feeds.test.ts) use synthetic events. The [inventory run](../__tests__/feedScale.test.ts) generates one page at a time, uses a temporary private directory and removes it after verification. Neither requires credentials or a network connection.

## Register a source

Construct the adapter in trusted server code. Supply the existing `IngestionDependencies` ports for `authorize` and `store`, an authenticated actor and, when appropriate, an organization. The optional `now` dependency is for deterministic tests. Never take the actor or a storage path from an event. Use a private store with atomic create-if-absent and consistent read-after-write. The server must verify the origin of events and resolve the registered source within the authorized scope.

```ts
const feed = createIngestionFeed({ authorize, store }, actor, organization);
await feed.register({
  feed_id: "gauges",
  source_id: "observatory",
  delivery: "event",
  format: "jsonl",
  starts_on: "2026-01-01",
  cadence: "daily",
  due_hour_utc: 9,
  missing_after_hours: 6,
  lookback_periods: 4,
  contract: {
    version: "weather-1",
    fields: [
      { name: "site", source: "station", type: "string" },
      { name: "rain", source: "mm", type: "decimal" },
    ],
    business_keys: ["site"],
  },
});
```

`describe("gauges")` returns the scope, parsed contract and digest, engine version and processing limits. Registering identical settings is safe. Use a new feed ID for a different contract, cadence or source. A worker refuses incompatible engine versions or limits.

## Receive and replay

The source supplies an immutable manifest. Its page digests cover the original bytes, including CRLF and trailing whitespace. The source digest covers the ordered concatenation with no inserted separators. Each page contains complete UTF-8 JSONL records. Every nonfinal page ends in LF. The trusted reader must enforce the advertised size while fetching one page. The adapter checks the size and digest again before saving it.

```ts
const version = { feed_id: "gauges", period: "2026-01-01", revision: 1 };
const event = {
  ...version,
  source_id: "observatory",
  source_version: "snapshot-1",
  kind: "data",
  source_sha256: wholeSourceSha256,
  expected_rows: 2,
  pages: [
    { bytes: firstByteCount, sha256: firstSha256 },
    { bytes: secondByteCount, sha256: secondSha256 },
  ],
};
const view = await feed.onDelivery(event, readPage);
const evidence = await feed.receipt(version);
if (view.accepted?.revision === version.revision) {
  const gold = await feed.readPage({ ...version, stage: "gold", page: 0 });
}
```

- `readPage(request)` returns a single `Uint8Array`. The request includes scope, source ID, feed ID, period, source version, revision, zero-based page, byte count and digest. A receipt preserves the first observation time and intake path. It also exposes the event, per-page digests, the first failed fetch for each page and the next pending page.
- A revision is a positive sequence number per period. Reusing a revision or source version for different input fails. A duplicate completed notice reuses the receipt. Concurrent notices can both fetch a page, but immutable writes converge.
- `resume(version, readPage)` reuses staged originals and completed page artifacts, verifies their hashes and rebuilds occurrence-wide checks. Supply the same version reader for missing pages. With all originals present, `resume(version)` works offline. A storage failure can interrupt a call. Inspect coverage, then retry.
- If a source page cannot be fetched or its byte count or digest differs from the manifest, capture stops before later pages. The revision stays held with `resumable: true`. Restore access to the original source version and resume at `next_page`. Earlier checkpoints and the previous accepted population stay available.
- After a page passes those checks and is saved, parsing or record-boundary issues hold the revision while capture continues with later pages. Once all pages are captured, the adapter checks the whole-source digest and row count and records a final result. The first issue is retained. Further cross-page key checks and final control reconciliation are skipped after an issue. A completed hold has `resumable: false` and requires a corrected source version and higher revision.
- Selection uses the highest eligible revision for the period. A newer partial or held delivery leaves earlier accepted records readable. An older arrival cannot roll back a newer selection. Pin every gold page read to one revision. The adapter rechecks selection after loading each gold page. Restart the read if that revision ceases to be selected.
- Bronze is the original page. Silver contains normalized rows with page-local source coordinates. Both remain private evidence for a held revision. Gold is available only for the selected revision. Validation authorizes no downstream publication.

## Resolve gaps

`coverage({ feed_id: "gauges" })` lists the registered lookback. Specify inclusive `from` and `through` dates for a different window. Dates are UTC and aligned to the daily or weekly cadence from `starts_on`. Future periods are refused. Coverage reports the latest observation, all retained revisions, the selected population, completed bytes and pages, and recovery guidance.

| Status | Operator action |
| --- | --- |
| `pending` | The due hour has not passed. |
| `late` | Check the source. The deadline has passed but the missing threshold has not. |
| `missing` | Request a bounded backfill or obtain a confirmed no-activity reference. |
| `held` | Check `reason` and `latest.issue`. Resume an interrupted or failed fetch. For a completed validation hold, review private evidence and submit a corrected source version and higher revision. |
| `accepted` | Read the selected gold pages. `arrived_late` records a late first observation even after recovery. |
| `no_activity` | An explicit source confirmation covers this period. No rows were fabricated. |

```ts
await feed.backfill(
  { feed_id: "gauges", from: "2026-01-01", through: "2026-01-04" },
  lookupOccurrence,
  readPage,
);
```

The lookup receives `{ scope, source_id, feed_id, period }` once per period in order. Return a matching delivery, `null` for no observation, or a confirmation such as `{ ...version, source_id: "observatory", source_version: "notice-2", kind: "no_activity", confirmation: "notice-101" }`. A blank file or absent lookup never confirms inactivity. A confirmation that would displace an already observed lower data revision is held. If lookup fails, earlier completed periods survive and the same range can be retried.

## Bounds and evidence

- Each delivery has at most 64 pages of 256 KiB each (16 MiB of input). A page uses the engine's 10,000-row, 100-column and 16 MiB per-artifact limits. A delivery can accept up to 65,536 rows. Flat detail mappings, business keys and fixed controls are supported. Grouped output and non-JSONL contracts are refused.
- Coverage spans at most 31 periods. Backfills process up to seven aligned periods sequentially. Each period has 32 immutable version slots. Duplicate notices consume no additional slots. At capacity, preserve the history and register a successor feed.
- Memory includes one page and its normalized artifacts, up to 65,536 business-key digests and bounded per-page control subtotals. The adapter never joins the complete source or accumulates all output records.
- One local Node 22.24.0 and Vitest 3.2.4 run processed 10,715,136 bytes and 24,576 rows in 48 pages. It stopped before page 12, reopened the store and fetched only the remaining pages. Every mapped record matched the expected SKU and quantity in order, and the reconstructed source hash matched. The maximum concurrent fetch count was one. The largest write was 223,232 bytes. Worker heap went from 37,695,064 bytes at baseline to a sampled peak of 38,478,640 bytes. Peak sampled array buffers were 4,581,145 bytes. Process high-water RSS was 220,048 KiB including the test runner. These figures describe one synthetic run. Allocation, garbage collection and runner overhead vary.

Hosted adoption still requires a trusted event source, bounded page reader, current membership and private storage checks, and qualification of retry, access and readback behavior in that environment.
