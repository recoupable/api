# Recoup ingestion for Node.js

Run a versioned mapping against source bytes in Node.js 22 or later. The package exposes the same readers and transformation pipeline used by the API. It runs locally with caller-supplied data and requires no account or hosted service.

From the API repository, run `node packages/ingestion/build.mjs`, then `npm pack ./packages/ingestion`. In a separate Node project, run `npm install /path/to/recoupable-ingestion-0.0.0-dev.0.tgz`. This development package is private. [Standalone distribution #820](https://github.com/recoupable/mono/issues/820) remains pending, including release ownership, licensing, notices, registry publication and verification of a published version.

```js
import { ingestionContractSchema, runIngestionPipeline } from "@recoupable/ingestion";

const contract = ingestionContractSchema.parse({
  version: "inventory-1",
  fields: [{ source: "Count", name: "items", type: "integer" }],
  controls: [{ field: "items", expected: "3" }],
});
const input = new TextEncoder().encode("Count\n3\n");
const result = await runIngestionPipeline(input, "csv", contract);
if (result.status === "ready") console.log(result.gold.records);
```

For a processing receipt, retain the source digest from `hashIngestionBytes(input)`, the canonical contract digest from `hashIngestionValue(contract)`, the selected format or reader identity and the reported engine version of accepted output.

Use a built-in format or pass a local reader with an ID, version and `read(bytes, contract)` function that returns rows with source coordinates. A reader runs as trusted code in your process. Change its version when its behavior changes. A ready result passed the declared validations. Require independent controls appropriate to the target before business publication.

Use `inspectIngestionWorkbook(bytes)` to inventory XLSX tabs and sample up to five nonempty rows per tab before drafting a mapping. Physical row numbers and column positions stay visible. Sample cells are clipped at 200 Unicode code points. A row is marked when any of its cells is clipped. Tabs with unsupported sample cells retain their inventory entry and report a sheet issue. Review each tab’s role and validate the draft with `runIngestionPipeline` against the original workbook.

The [standalone example](examples/standalone.mjs) exercises rainfall observations, a library inventory reader, layout drift and replay. From the API repository, `node packages/ingestion/test-consumer.mjs` builds and packs the artifact, installs it into a temporary consumer, runs the examples and checks TypeScript imports.

## Review a new source

Run `node node_modules/@recoupable/ingestion/examples/review.mjs` from an isolated consumer. The [example](examples/review.mjs) shows a wrong column, a failed total, the revised contract and repeatable processing of the accepted mapping. It uses synthetic input and makes no external calls.

Run `node node_modules/@recoupable/ingestion/examples/royalty.mjs` to review the bundled synthetic royalty workbook. The [royalty example](examples/royalty.mjs) uses a separate in-memory store for that process. Its two detail tabs use different amount headings. Their values of `90.004` and `9.996` reconcile to `Summary!B2` at `100`. The first run holds both rows because the account assignment is unconfirmed. After checking the synthetic register, the example supplies its reference, dry-runs a new version, accepts it and replays both rows for account `001`. The headings, policy and approval evidence come from the consumer.

Use `inspectIngestionSource(bytes, format, layout)` for bounded samples and `reviewIngestionMapping(request, context)` for a complete review. Enumerate `mappingRequestSchema.options.map(s => s.shape.operation.value)` or inspect `mappingRequestSchema` and `mappingTargetSchema` with Zod's JSON Schema converter. No hosted transport is needed.

1. `inspect` captures the input under a source ID. `propose` takes that ID and a versioned target with field types, names, optional aliases, keys, exclusions with reasons, and independent controls. Specify the single worksheet with `sheet` or declare every tab in `workbook.sheets`.
2. `dry_run` checks the proposed contract against the original bytes. Verify each critical source and supply its exact heading and `evidence_ref`. An explicit `constant` always needs independent evidence and cannot select a source or aliases. Use `allowed_values` for a list of permitted non-null normalized strings. Review held rows, totals and unresolved questions.
3. `revise` takes the prior run ID, a new target version and a reason. Dry-run it again. An authorized reviewer can explicitly `accept` an eligible dry-run ID with a reason.
4. `replay` takes the acceptance ID and optionally a new inspected source ID. On drift, revise from the held run using its returned target. Only use the exact captured bytes and returned contract with `runIngestionPipeline` after a ready replay.

Supply the actor, scope and private `ArtifactStore` from the trusted host. Scope is `account/<actor>` or `organization/<id>`. Enforce organization membership before each call and supply a `recheck` callback for mutable access. The store must implement atomic create-if-absent and durable reads across sessions. Keep private records, samples and receipt IDs within that scope. This example's in-memory store lasts one process.

For automated decisions, supply an `authorizeAcceptance` callback in the trusted context. Check the actor's permission and compare the target's evidence references and compiled contract against your own authoritative records. The callback receives the scope, actor, source, run and proposal IDs, target, contract, version, contract digest and decision reason. Only a result of `true` allows the decision to be recorded. Without this callback the host is responsible for verifying the review before calling `accept`. An evidence reference records a citation, and the engine cannot independently establish its truth.
