# Recoup MCP code-mode pilot

`/mcp/code` exposes two tools, `search` and `execute`. It is disabled by default. Keep `/mcp` as the named-tool control. The pilot uses Recoup's existing OAuth verifier, protected-resource metadata at `/.well-known/oauth-protected-resource/mcp` and canonical `/mcp` audience. It does not install or change an app.

## Connection and scope

Use only a disposable account and synthetic organization in an isolated nonproduction environment. With `RECOUP_MCP_CODE_PILOT_ACCOUNTS` unset, GET and POST return 404. A comma-separated allowlist enables the read pilot for matching active full `mcp:tools` grants. Selected-context and limited personal grants cannot use this route.

The default reads cover catalogs and saved release-track observations. To compare a single synthetic UTF-8 draft, set `RECOUP_MCP_CODE_PILOT_BRIEF_PATH` to its relative Markdown path under `releases/` in that account's sandbox repository. Compare `recoup://release-brief/draft` with `read_release_brief_draft` through `execute`. The server selects the repository and path.

The optional review profile requires [database #145](https://github.com/recoupable/database/pull/145) and explicit enrollment. Leave `RECOUP_MCP_CODE_PILOT_REVIEW` unset outside an approved test. The JSON profile requires all five fields.

| Field | Meaning |
| --- | --- |
| `accountId`, `clientId` | One enrolled account UUID and its existing OAuth client ID |
| `organizationId` | A different UUID for the disposable organization where the actor has current access |
| `requestIds` | One to eight exact release case UUIDs in that organization |
| `mode` | `review` enables the single additive operation. `status` keeps reads and recovery while disabling writes. |

The review profile is restricted to local development, tests and previews. Verify that the backing database is disposable before enrollment. No tool takes an account, organization or credential override. The server rechecks the grant, client, resource, membership and configured scope, including before the transaction. A program cannot obtain the lease.

## A first metadata review

The following calls show tool arguments. Use the structured response from each call. A guide is optional and grants no authority.

1. Confirm the intended signed-in account and workspace. Inspect `search({query:"release"})`, then `search({id:"record_music_release_case_review"})`. Keep the latter response's `revision`. Stop if the write is absent.
2. Run `execute({revision, source:"async r => r.read('list_music_release_cases',{})"})`. This projects enrolled cases among the latest 50. Read the intended case by ID. Compare `actor_id`, `organization_id`, `request_id` and title against the intended fixture. Stop unless `reviewable` is true.

   ```js
   execute({
     revision,
     source: "async (r,p) => r.read('read_music_release_case',p)",
     params: { request_id: requestId },
   })
   ```

3. Only for an explicitly requested synthetic review, retain a unique run key before sending. Pass the exact current fingerprint and a stable per-step key. Each key uses 1–128 letters, digits or `._:-`. The Context operation trims the note and limits it to 2,000 characters. This records a metadata workpaper and gives no rights or distribution approval.

   ```js
   execute({
     revision,
     requestKey: runKey,
     source: `async (r,p) => r.act("record_music_release_case_review", {
       request_id:p.request_id, fingerprint:p.fingerprint,
       decision:"needs_changes", note:p.note
     }, {requestKey:p.stepKey})`,
     params: { request_id: requestId, fingerprint, note, stepKey: "case-1" },
   })
   ```

4. Check `execute({requestKey:runKey})` or `execute({runId})` from the same grant. A program's return value is untrusted. Use the server's `value.steps` from the status call. Each saved step has a `stepId`, `receiptRef` and `readbackRef`. Reopen **each** review using its `readbackRef` as the independent Context review ID.

   ```js
   execute({
     source: "async (r,p) => r.read('read_music_release_case_review',p)",
     params: { review_id: readbackRef },
   })
   ```

5. Verify the ID, actor, organization, case, fingerprint, trimmed note, `decision: "needs_changes"`, `state: "saved"` and `stale: false`. Compare with the owning Context read by ID and verify the review count increased by exactly one for a single successful step.

## Recovery and limits

- After a timeout or lost response, look up the **original** run key first. A failed program can have saved steps. Read every available reference even if the tool also reports an error. Do not automatically generate a new key or repeat an uncertain effect.
- Only first admission can run a keyed program. Same-input retries recover status. Changing the program or parameters under that key conflicts. An expired five-minute lease becomes `unknown_outcome` and cannot be reclaimed. Status and `execute({runId,resume:true})` never dispatch work. There is no pending approval in this operation.
- For rollback, keep the allowlist, account, client, grant, audience, organization and request IDs stable and switch only to `mode: "status"`. Refreshing a token on the same grant preserves the binding. Revocation or loss of access prevents further lookup. Escalate unresolved outcomes to the authorized workspace owner.
- A read program needs no run key. The QuickJS guest has no filesystem, network or credentials. Limits include 8,192 source characters, 64 KiB of parameters, eight nested calls, 64 KiB of result data and an eight-second program deadline.
- Native clients can page through `skills/list`, inspect `skills/get` and fetch files via `resources/read`. The direct fallback offers `search({})` for previews, `search({query})` for mixed matches, `search({cursor})` for the next page and `search({skill,file})` for an exact file (default `SKILL.md`). Search pages contain up to eight items. A changed revision requires fresh discovery.

## Reproduce the local checks

After installing the frozen dependencies, run the transport tests and, separately, the opt-in database test. Use a trusted local database checkout with the fixture from [623b50b](https://github.com/recoupable/database/commit/623b50bc27a9968a3587deb331a0b402b926a784). Put PostgreSQL 15 binaries, Python 3 and Node 22 on PATH. The fixture starts a private Unix-socket cluster and removes it on exit. The test rejects inherited database settings.

```sh
pnpm exec vitest run --no-file-parallelism --maxWorkers=1 --minWorkers=1 \
  app/mcp/code/__tests__ lib/mcp/codeMode app/mcp/__tests__/oauthRoute.test.ts \
  app/mcp/__tests__/selectedContextRoute.test.ts lib/mcp/oauth/__tests__/fullOAuthCatalog.test.ts
env -i PATH="$PATH" LC_ALL=C TZ=UTC CI=1 MCP_CODE_DATABASE_ROOT="/absolute/path/to/database" \
  node_modules/.bin/vitest run --config scripts/mcp-code-mode/vitest.config.ts
```

On 2026-12-29 the in-process SDK and modern HTTP tests listed exactly two tools, paged 102 synthetic guides (100 + 2 natively), loaded the last guide on demand and checked mixed search, denial, cancellation and revision changes. The PostgreSQL test read two cases, raced two clients on one key and found one new review. It checked the row and the independent Context read. A separate run saved two steps, threw and lost its response. A fresh client recovered both IDs with no extra dispatch. Stale or incomplete evidence, changed input, the wrong account and lost membership added no reviews.

These tests use synthetic OAuth records, an in-process transport and local service-role SQL in place of hosted PostgREST. They do not demonstrate an installed login, model-visible startup or provider action. Before enabling a hosted pilot, the owner must verify the existing client's sign-in against the isolated target and canonical audience, confirm the account and workspace, and repeat the single authorized review and readback. Record the host version, negotiated protocol, visible guide summaries before the first model call and any required host interactions separately. Stop on an audience mismatch. Keep draft saves, private cases and approval flows outside this qualification.

[Protocol](https://github.com/recoupable/api/pull/1312) · [Read pilot](https://github.com/recoupable/api/pull/1317) · [Discovery](https://github.com/recoupable/api/issues/1307) · [First action](https://github.com/recoupable/api/issues/1308) · [Installed clients](https://github.com/recoupable/mono/issues/752)
