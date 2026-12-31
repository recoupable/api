# Qualifying ingestion recovery

Use the [ingestion setup and preview instructions](../../lib/ingestion/README.md#hosted-qualification) for the authenticated API. Keep the same `organization_id` on every call. The runner uses ordinary account keys in HTTP `x-api-key` and standard MCP Bearer authentication. HTTP also accepts a Recoup key or an existing account's Privy token as Bearer. Standard MCP accepts a Privy token. Delegated OAuth does not expose ingestion. These checks exercise the ordinary key path.

## Local verification

From the API checkout with dependencies installed, use Node 22.18+ and PostgreSQL 15 or 17. Pass a **reviewed local database checkout and full commit SHA**. The script reads SQL from that revision with `git show` and never checks out or modifies the database repository.

```sh
PG_BINDIR=/path/to/postgresql/bin \
  bash scripts/ingestion-qualification/testLocal.sh /path/to/database "$DATABASE_COMMIT_SHA"
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 scripts/ingestion-qualification lib/ingestion/__tests__
pnpm typecheck:ingestion
```

The first command owns a temporary PostgreSQL cluster, a private socket, a password-protected loopback port for the destination tests, and an ephemeral HTTP listener. It initializes minimal prerequisite tables, applies the site activity and both catalog migrations, runs one test worker and removes the cluster on exit. It uses no provider credentials or pre-existing database URL. It generates a temporary password and passes its own disposable loopback URL to the destination tests. The second command runs the regular suites. The database cases opt in only when the fixture supplies their connections.

- Real components include HTTP over loopback, the API and MCP route handlers, the MCP SDK client, API-key hashing and account authorization, the ingestion tool, the workflow and step functions, and the SQL catalog and rate counter under the service role.
- Synthetic accounts have disjoint memberships. Local adapters stand in for key and membership lookups, Supabase Storage and RPC transport, Redis time and leases, and hosted Workflow scheduling. The test drops a database acknowledgement after commit, observes the private job still queued, retries within and after the simulated lease and compares the original catalog page with the recovered one. A valid marker short-circuits the retried worker. An invalid or mismatched marker stops it without rewriting evidence.
- The public import list includes the source and gold digests and row counts. It omits the engine version and the contract and silver digests. HTTP and MCP job receipts include all three. The local test checks the entire persisted SQL result against those receipts for held and recovered imports and compares the result before and after replay.
- The destination tests exercise the PostgreSQL adapter in a separate disposable database. Each configured external destination still needs its own authorized identity, commit, rollback and replay checks.

## Hosted verification

1. Confirm a dedicated synthetic preview at the approved API SHA. Check the private 16 MiB bucket and server-only policies, both catalog migrations in order, service-only catalog and rate functions, and isolated dispatch and Workflow settings. A ready preview or a branch-specific database alone does not establish these conditions. Use the preview's own activation and rollback approvals. Start with the gate off and verify private, uncached HTTP 404. After enabling only the qualified preview, verify unauthenticated HTTP 401.
2. Use the two ordinary accounts and `run` mode from the linked instructions. Record each `submitted` job and dataset. A `verified` line requires the same completed replay, matching HTTP and MCP receipts, exact original and silver readback, one matching catalog import, and nonmember refusals. Ready gold and catalog records must agree. Held input must show the failing 11 versus 10 control, HTTP 409 for gold and records, and unavailable MCP results for both. MCP intentionally returns a generic error, so retain the HTTP status and the successful member reads too.
3. For an authorized interruption test, retain worker history showing the failed attempt on the ready inventory job. A queued receipt by itself cannot distinguish a running worker from an exhausted one. Confirm the private job is still queued. Resolve the underlying cause and allow the ten-minute dispatch lease to expire before redispatch. Never remove a shared lease or overwrite an artifact. Keep the same deployment, organization and request. If the worker already recovered, use `run` to verify completed replay and retain the original retry history separately.

```sh
node scripts/ingestion-qualification/run.mjs recover "$DEPLOYMENT_ID" "$API_COMMIT_SHA" "$QUEUED_JOB_ID"
```

`recover` checks the deterministic job identity and the same queued receipt over both transports before resubmitting the original fixture. It never injects a failure. Match `queued_before_replay`, `submitted` and `verified` by job ID and compare the dataset with the original submission. Retain the failed and successful attempt IDs, lease observations, version and digests. A catalog commit can precede the private marker. Verify one import and exactly two rows after recovery. Keep credentials, bypass headers, raw files and private logs out of shared reports.

If qualification fails, stop submissions and preserve receipts. With release approval, disable `INGESTION_ENABLED` for the affected deployment, redeploy and verify private HTTP 404 and absence of the tool in a fresh standard MCP session. Inspect outstanding work before re-enabling. Preserve the additive schema, originals and delivery receipts. Production rollout and readback are separate release decisions.

## Evidence boundaries

[API #1320](https://github.com/recoupable/api/issues/1320) records the December 4 production royalty submission, matching MCP receipt and gold, and nonmember job denials on both transports at [5967aed5](https://github.com/recoupable/api/commit/5967aed5ae3253529bd656d451f4ff8dbf88831e). The local inventory exercise adds held, duplicate, interruption and denial coverage. It does not establish hosted retry history, lease expiry, bucket policy or delivery to a configured external database.
