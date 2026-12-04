# Recoup ingestion for Node.js

Run a versioned mapping against source bytes in Node.js 22 or later. The package exposes the same readers and transformation pipeline used by the API. It runs locally with caller-supplied data and requires no account or hosted service.

From the API repository, run `node packages/ingestion/build.mjs`, then `npm pack ./packages/ingestion`. In a separate Node project, run `npm install /path/to/recoupable-ingestion-0.0.0-dev.0.tgz`. This development package is private pending the standalone distribution release.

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
