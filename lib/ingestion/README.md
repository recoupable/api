# Data ingestion

Private, versioned processing from source files or configured JSON APIs through bronze, silver and gold into export artifacts or an external Postgres database. All code lives in this API repository.

Organization-owned imports can also store queryable gold rows in Recoup's existing shared database. See [Organization datasets](./CATALOG.md) for the default internal destination, migration order and list/record operations. No database per organization is required.

## Operating contract

See [Review a mapping before import](./MAPPING.md) for the pending `mapping` action, explicit acceptance, and reuse of a reviewed source through `create`. The standalone package exercises the same review steps locally.

- **Bronze:** exact original bytes, SHA-256, retrieval time and source occurrence. Private originals are never uploaded to public media storage.
- **Silver:** mapped and typed source-grain records, source row/sheet/page coordinates, validation issues and exact reconciliation controls.
- **Gold:** business-ready detail or explicit grouped sums, with field types and contract/engine versions. Only a job with no blocking issues produces gold.
- **Delivery:** explicit selection of an exact gold digest and a configured destination. Rows and the durable delivery receipt commit together in the destination database.

A job manifest links the source digest and immutable processing contract. The completion marker links the silver and gold byte digests. Stage objects are create-only; conflicting retries cannot replace earlier artifacts. Changes to bytes, mappings or rules require a new idempotency key. The manifest pins the engine generation. Existing single-source contracts continue to select engine 1, including retries of previously queued jobs. An explicit workbook package selects engine 2. A worker refuses a manifest that names an unsupported engine for its contract. Engine 2 preserves the visible text and spacing of literal and rich text runs in document order and rejects malformed inline strings. Engine 1 retains its original text decoding for replay.

`ready` means the declared parsing/validation contract passed. It does not establish financial definitions, provider completeness, rights, ownership or business approval. `held` keeps silver and issues but has no gold. `rejected` retains the original with a reader/limit error. Review a held job, change its explicit contract and create a new version; there is no automatic schema alteration or silent dropping of bad rows.

## Setup

Disabled by default. Before enabling a deployment:

1. Provision a dedicated empty **private** Supabase Storage bucket with a 16 MiB `file_size_limit` and set `INGESTION_STORAGE_BUCKET`. Allow `application/octet-stream` and ensure the project upload ceiling permits 16 MiB. Keep its object policies server-only; do not give anonymous/authenticated clients direct reads, writes or bucket updates. The service verifies the bucket is private before every storage operation. Retention and region are operator decisions; this implementation never deletes originals automatically.
2. Configure the API's existing Supabase service credentials and Vercel Workflow runtime. Manifests, originals, results and stage outputs are durable private objects. The existing service-only `take_site_request` primitive from the Sites activity migration is required for per-minute counters. Configure `INGESTION_REDIS_URL` (or the existing `REDIS_URL`) for atomic dispatch leases; acquisition and dispatch fail closed when their controls are unavailable.
3. For organization imports, apply `20261110010000_ingestion_catalog.sql` followed by `20261110010100_ingestion_catalog_page_budget.sql` in the existing database first; see [Organization datasets](./CATALOG.md). Optionally configure source connectors and destinations below. Verify access with synthetic fixtures before production data. No source or destination is inferred from client names or request URLs.
4. Set `INGESTION_ENABLED=true` only after deployment qualification. There is no added billing or recurring schedule.

Operations are exposed by `POST /api/ingestion`, read-only `GET /api/ingestion?job_id=...&stage=gold` (omit `stage` for job state) and the standard authenticated MCP tool `ingestion`. Identity comes from `x-api-key` or Bearer authentication; never supply `account_id`. Optional `organization_id` requires current membership. Requests are limited per authenticated actor, scope and operation: 10 creates/deliveries, 30 artifact reads and 120 status reads per minute, for both HTTP and MCP. Personal and organization namespaces are distinct. Organization-scoped jobs are shared with currently authorized organization members. Workers recheck the initiating actor's access before processing and publication; reads and delivery also recheck access. Delegated OAuth does not expose this tool.

## HTTP operations

All responses are private and uncached. Request JSON is streamed with a 3 MiB ceiling. Inline decoded files are limited to 2 MiB; larger files need a future staged-upload/worker extension.

### Create

```json
{
  "action": "create",
  "idempotency_key": "income-2026-11-v1",
  "source": {
    "kind": "inline",
    "filename": "income.csv",
    "format": "csv",
    "content_base64": "SUQsQW1vdW50CjAwMSwwLjEKMDAyLDAuMgo="
  },
  "contract": {
    "version": "income-v1",
    "fields": [
      { "name": "id", "source": "ID", "type": "string" },
      { "name": "amount", "source": "Amount", "type": "decimal" },
      { "name": "currency", "constant": "USD", "type": "string" }
    ],
    "business_keys": ["id"],
    "controls": [{ "field": "amount", "expected": "0.3", "tolerance": "0" }]
  }
}
```

Returns HTTP 202 with `job_id` and `status`. Repeat the identical request/key to recover dispatch failure or reuse a completed result. A changed input under the same key is refused. Source capture and the manifest finish before dispatch. A manifest without a result remains `queued`, including a workflow whose retries have exhausted: repeat the original create request to redispatch after fixing infrastructure and expiry of its ten-minute dispatch lease. Uncertain starts retain that lease to suppress duplicate submissions. A lease is time-bounded: late retries may create another workflow wakeup, while immutable artifacts and destination receipts still converge safely. There is no unattended dispatch-recovery sweep or workflow-failure mirror yet.

### Read and export

```json
{ "action": "read", "job_id": "<64-character job ID>" }
```

Returns state, source digest, read/output counts, controls, bounded issues and artifact digests. Issues identify coordinates/fields and codes; source values are kept in private artifacts. `issue_count` and `issues_truncated` make bounded diagnostics explicit.

```json
{ "action": "artifact", "job_id": "<job ID>", "stage": "gold" }
```

`stage` is `bronze`, `silver` or `gold`. Bronze returns native bytes as base64 plus filename/format/digest. Silver/gold return private JSON artifacts. Gold values remain strings or null so identifiers and decimals survive JSON and client transport. Review/export large artifacts through HTTP rather than model context. There is no cross-account listing endpoint or public artifact URL.

### Deliver

```json
{
  "action": "deliver",
  "job_id": "<job ID>",
  "destination_id": "analytics",
  "gold_sha256": "<exact digest returned by read>"
}
```

Only ready, integrity-checked gold can be delivered. The destination must be configured for the authenticated scope. Never approve publication merely because validation passed. A successful response includes `delivery_id` and `{ "committed": true, "rows": 2 }`. The count is accepted input/output rows, not a split of inserted versus updated rows.

## Parsing and transformations

| Format | Supported behavior |
| --- | --- |
| CSV/TSV | UTF-8, quoted multiline records, explicit delimiter/header row, strict widths and unique headers |
| JSON/JSONL | Array records or an explicit `records_path`; lossless numeric tokens; nested cell values rejected |
| XLSX | Native XML text/numeric tokens, shared strings, explicit single-sheet selection or a declared workbook package, actual source row coordinates. Selected sheets reject formulas |
| PDF | Native text using an explicit reviewed `text_table: { review_ref, separator }`; page coordinates retained; any blank/unextracted page, repeated header or newline separator requires correction/review rather than silently losing rows |

`text_table.review_ref` records the caller's declaration that the literal PDF layout was reviewed; Recoup does not verify it against an approval registry. PDF `source_row` is a cumulative nonempty text-line ordinal, accompanied by `source_page` in silver; it is not a physical line number on that page.

Limits: 10,000 data records, 100 columns, 2 MiB source bytes, 16 MiB stage artifacts, 1,000 workbook archive members and 16 MiB declared expansion, 50 PDF pages and 2 million extracted characters. Archive members are not written to the filesystem. Encrypted/legacy workbooks, general archives, Parquet, OCR and arbitrary document interpretation are not implemented.

Fields support `string`, `decimal`, `integer`, ISO `date`, and literal `boolean`, plus explicit constants and `nullable`. Trimming is opt-in. Currency symbols and period meanings are never guessed. Decimal/thousands separators are declared; malformed grouping is rejected. Identifiers declared as strings preserve leading zeros. Spreadsheet numeric formatting does not manufacture missing identifier zeros. Date serials require an explicit future conversion; date fields currently need ISO text.

Every source column must be mapped or named in `ignored_columns`. Any repeated business key, missing/invalid required value or unmapped column holds the entire gold publication. `controls` sum a numeric field with exact decimal arithmetic; optional `where` values scope a control to a currency/period/etc. Never combine distinct economic measures without an explicit approved transformation.

Controls require at least one matching record, even for an expected zero. Normalized output expansion is bounded incrementally before whole-artifact serialization.

Optional `aggregate: { group_by: ["currency"], sums: ["amount"] }` produces grouped gold with exact sums. Null sums hold publication. There are no arbitrary code execution, SQL transforms, implicit joins, currency conversions, ownership inference, deduplication by apparent income or automatic deletes. Extend readers and transformations behind their own tests/contracts.

## Workbook packages

Use `contract.workbook.sheets` to combine detail tabs into one dataset and reconcile it against totals printed elsewhere in the same workbook. A package declares each worksheet exactly once, including hidden sheets. Data sheets load in the contract's order. An undeclared or missing worksheet rejects the package. A control mismatch or business key repeated across tabs holds the complete output.

```json
{
  "version": "inventory-1",
  "fields": [
    { "name": "sku", "source": "SKU", "type": "string" },
    { "name": "units", "source": "Units", "type": "integer" }
  ],
  "workbook": {
    "sheets": [
      { "name": "East", "role": "data", "header_row": 2, "columns": { "Shipped": "Units" } },
      { "name": "West", "role": "data" },
      { "name": "Summary", "role": "control", "checks": [{ "cell": "B2", "field": "units" }] },
      { "name": "Notes", "role": "ignore", "reason": "Instructions for warehouse staff" }
    ]
  }
}
```

Per-sheet `columns` renames physical headers to the shared source names in `fields` or `ignored_columns`. Names and case must match. Record limits and business keys apply across the workbook. Silver retains sheet coverage, ignored reasons and original row coordinates. Control sheets supply literal decimal values at explicit cells, with optional `where` and `tolerance` using the same rules as fixed controls. Their rows are excluded from detail. Completion evidence identifies each source control's worksheet and cell. A control checks its configured coordinate and matching rows. Its row label and records outside its filter need their own validations. Workbook completion receipts include `contract_sha256`, the SHA-256 of the canonical parsed contract including defaults. Consumers can recompute it with `hashIngestionValue(ingestionContractSchema.parse(input))`. A data sheet containing only its header contributes zero rows.

For a standalone Node consumer, see the [portable ingestion package](../../packages/ingestion/README.md). Trusted local readers can emit source rows for the same validation pipeline. Their IDs and versions are recorded in ready output. The hosted service offers its built-in, versioned readers.

## Configured JSON source

Set `INGESTION_SOURCES_JSON` to an array:

```json
[
  {
    "id": "report-snapshot",
    "scope": "organization/11111111-1111-4111-8111-111111111111",
    "url": "https://reports.example.com/export",
    "token_env": "INGESTION_SOURCE_REPORTS"
  }
]
```

Store the token in the named server secret. Use `source: { kind: "connector", connector_id: "report-snapshot" }` with the ordinary contract. URLs are operator-controlled, HTTPS-only and never caller supplied; redirects are refused. Fetch is bounded by 15 seconds and 2 MiB. The exact response body becomes bronze. A reused job/key reuses its original captured snapshot. This is one JSON response, not pagination, CDC or proof of complete source history. A new retrieval needs a new key. Tokens and source URLs are excluded from job artifacts and errors.

## External Postgres / Supabase destination

Set `INGESTION_DESTINATIONS_JSON` to scoped configuration:

```json
[
  {
    "id": "analytics",
    "scope": "organization/11111111-1111-4111-8111-111111111111",
    "connection_env": "INGESTION_DB_ANALYTICS",
    "database_id": "33333333-3333-4333-8333-333333333333",
    "schema": "public",
    "table": "income",
    "columns": ["id", "amount", "currency"],
    "mode": "upsert",
    "business_keys": ["id"],
    "receipt_schema": "ingestion",
    "receipt_table": "delivery_receipts"
  }
]
```

The named secret contains the connection URL. TLS certificate verification is required. URL query options do not override it. Provision target tables, unique keys and receipt table before use; the worker does not alter client schemas. Example receipt DDL:

```sql
CREATE SCHEMA IF NOT EXISTS ingestion;
CREATE TABLE ingestion.destination_identity (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  database_id uuid NOT NULL UNIQUE
);
-- Generate an identity once per logical database; this example is synthetic.
INSERT INTO ingestion.destination_identity(database_id)
VALUES ('33333333-3333-4333-8333-333333333333');
CREATE TABLE ingestion.delivery_receipts (
  delivery_id text PRIMARY KEY,
  artifact_sha256 text NOT NULL,
  target text NOT NULL,
  config_sha256 text NOT NULL,
  row_count integer NOT NULL CHECK (row_count > 0),
  committed_at timestamptz NOT NULL DEFAULT now()
);
```

Grant the connection role only required target read/insert/update and receipt read/insert permissions, schema usage and necessary sequence privileges. It should not own schemas, change tables or bypass RLS. Keep receipts immutable and durable for as long as deliveries may be retried. Grant only SELECT on `destination_identity` to the runtime connection and keep the marker immutable. The configured `database_id` must match this live marker before receipt checks or writes. After verifying the live marker, a private create-only Recoup binding also fixes each scoped destination ID to that logical database identity and its complete parsed target/receipt configuration. Changing the expected identity, target/receipt configuration, secret name or connection to another database requires a new destination ID; password rotation and a new endpoint for the same logical database do not.

The adapter locks each delivery, checks its existing receipt, validates target column types, and inserts/upserts with bound JSON parameters. Postgres `RETURNING` values are checked before commit: numeric rounding, string coercion and trigger changes cause rollback. Floats are refused for decimal fields. Output rows and receipt share one transaction. After a lost acknowledgement, retry the exact delivery; the client receipt proves whether it committed. This gives idempotency per destination/job/output, not semantic deduplication across jobs. Append mode deliberately appends new jobs; use explicit business keys/upsert for revised populations. There is no cross-job newest-wins policy, automatic deletion, rollback command or multi-destination transaction.

## Verification and extension

### Hosted qualification

Run the [synthetic qualification check](../../scripts/ingestion-qualification/run.mjs) against a ready Recoup API **preview**. It obtains the immutable preview hostname and commit from Vercel. Use Node.js 22.18 or newer. Install the Vercel CLI with `npm install --global vercel`, then run `vercel login` with an account that can read the `recoup` team's deployments. Install the API dependencies with `pnpm install --frozen-lockfile`.

```sh
node scripts/ingestion-qualification/run.mjs check <deployment-id> <40-character-commit>
```

`check` reads the unauthenticated gate and cache policy. To exercise the worker, deploy the accepted modular core revision with its v2 workbook contract. Use an isolated preview database and private bucket, run both catalog migrations in order, verify the service-only rate counter and the preview’s Redis lease storage, and set `INGESTION_ENABLED=true` for this preview. A preview pointed at production services is unsuitable for this exercise.

Supply `INGESTION_QUALIFICATION_ORG`, `INGESTION_QUALIFICATION_MEMBER_KEY` and `INGESTION_QUALIFICATION_NONMEMBER_KEY` through the environment. Use a dedicated synthetic organization and ordinary API keys for two distinct accounts. Only the member belongs to the organization. For a Vercel-protected preview, optionally supply `INGESTION_QUALIFICATION_VERCEL_BYPASS` for that preview. The standard MCP session uses the member’s API key as its bearer credential. Delegated OAuth does not expose ingestion.

```sh
node scripts/ingestion-qualification/run.mjs run <deployment-id> <40-character-commit>
```

`run` submits the included synthetic inventory workbook over HTTP. Its two items have string identifiers and quantities 4 and 6 with a separate worksheet control of 10. It checks replay, source and gold digests, catalog rows, HTTP/MCP readback, and nonmember denials. A second contract adds an incompatible total of 11 and must produce a held result. Both contracts use the same version label. Each HTTP and MCP receipt must return the independently pinned SHA-256 of its complete contract. Both synthetic jobs persist in the isolated preview. Repeating the command on the same deployment uses the same keys. Record the printed receipts with the release.

Complete the release evidence separately for interrupted worker recovery (record the same job before and after recovery), effective bucket policies, Redis lease duration, and any enabled external destination. If the preview fails, turn off its flag and redeploy while retaining the failed receipts. Production enablement has its own deployment decision and readback.

```sh
pnpm exec vitest run lib/ingestion/__tests__
pnpm typecheck:ingestion
```

For a disposable local database named `ingestion_test` only:

```sh
INGESTION_TEST_DATABASE_URL=postgresql://localhost:5432/ingestion_test \
  pnpm exec vitest run lib/ingestion/__tests__/postgres.integration.test.ts
```

The integration test creates a uniquely named schema and drops that schema afterward. It verifies actual loading/replay, concurrent delivery, exact identifier types and rollback on numeric rounding. No test uses production destinations.

Add source acquisition behind `acquire`, new readers behind `readIngestionRows`, transformations behind the versioned contract, durable storage behind `ArtifactStore`, and destinations behind `deliver`. A destination must state its atomicity/idempotency behavior; do not promise universal exactly-once delivery. Provider qualification, large-file capacity, CPU/memory containment for adversarial documents, hosted Workflow execution, private bucket policies and a real external database connection require deployment acceptance beyond local tests.

### Validation record — 2026-11-09

Implemented in an isolated API feature branch. Verified 49 ingestion tests (including four tests against disposable PostgreSQL 17) and 82 existing OAuth tests: 131 passing on Node 22.23.4. ESLint and ingestion type checking passed. The Node 22 production compile-only build passed. The production build compiled the application and passed TypeScript, then stopped during page-data collection because the local checkout lacks the existing `PRIVY_JWT_VERIFICATION_KEY` configuration.

No hosted storage, destination, deployment or production-data load was configured or exercised. Next: review the implementation, provision private storage and a synthetic external destination, then qualify the deployed HTTP/MCP/Workflow path before enabling intake. OCR, larger-file processing and additional destination types remain extensions, not shipped capabilities.

Follow-up on 2026-11-09: the complete OAuth compatibility suite passes locally after adding the explicit standard-only ingestion policy entry. CI now exercises ingestion against disposable PostgreSQL 15 and 17, and the general unit-test job uses the documented Node 22 runtime. The automatically deployed PR preview returned HTTP 404 with `Cache-Control: private, no-store` and the expected disabled response for `POST /api/ingestion`; this verifies the inactive route, not hosted processing or external delivery.

Review follow-up on 2026-11-09: added mixed-page PDF refusal, physical CSV header selection, manifest/original scope validation, post-trim null handling, native boolean checks, incremental output caps and nonempty controls. Destination retries now verify a protected live database identity and an immutable scoped binding. The processing core has a strict compiler target; legacy-backed transport and dependency wiring use the repository compiler settings in a second target, rather than pulling unrelated existing modules into strict mode. GET reads, safe diagnostics, request counters, conditional tool discovery and ten-minute dispatch leases share the same authenticated operations. All 89 ingestion tests pass, including five against disposable PostgreSQL 17; ESLint and both ingestion compiler targets pass. These additional runtime requirements must be configured and qualified before intake is enabled.
