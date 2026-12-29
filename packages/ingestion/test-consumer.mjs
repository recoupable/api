import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const directory = fileURLToPath(new URL(".", import.meta.url));
const consumer = await mkdtemp(join(tmpdir(), "recoup-ingestion-consumer-"));
try {
  execFileSync(process.execPath, ["build.mjs"], { cwd: directory, stdio: "inherit" });
  const [packed] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", consumer], {
      cwd: directory,
      encoding: "utf8",
    }),
  );

  await writeFile(
    join(consumer, "package.json"),
    JSON.stringify({ name: "ingestion-smoke", private: true }),
  );
  execFileSync(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      "--prefer-offline",
      "./" + packed.filename,
    ],
    { cwd: consumer, stdio: "inherit" },
  );
  const lock = JSON.parse(await readFile(join(consumer, "package-lock.json"), "utf8"));
  for (const name of ["next", "workflow", "@supabase/supabase-js", "@modelcontextprotocol/sdk"]) {
    assert.ok(
      !Object.keys(lock.packages).some(path => ("/" + path).endsWith("/node_modules/" + name)),
      `Unexpected hosted dependency: ${name}`,
    );
  }
  const examples = ["standalone.mjs", "review.mjs", "royalty.mjs"];
  for (const example of ["review-context.mjs", ...examples]) {
    await copyFile(
      join(consumer, "node_modules/@recoupable/ingestion/examples", example),
      join(consumer, example),
    );
  }
  for (const example of examples) {
    execFileSync(process.execPath, [example], { cwd: consumer, stdio: "inherit" });
  }

  await writeFile(
    join(consumer, "types.mts"),
    `
    import { ingestionContractSchema, mappingRequestSchema, reviewIngestionMapping, runIngestionPipeline, type IngestionReader, type PipelineResult, type MappingContext } from "@recoupable/ingestion";
    declare const host: MappingContext;
    const inspection = await reviewIngestionMapping({ operation: "inspect", source: { kind: "job", job_id: "0".repeat(64) } }, host);
    const headings: string[] = inspection.tables[0].headers;
    mappingRequestSchema.parse({ operation: "propose", source_id: inspection.source_id, target: { version: "1", fields: [{name:"v",type:"string"}] } });
    const contract = ingestionContractSchema.parse({ version: "example", fields: [{ name: "v", source: "v", type: "string" }] });
    const reader: IngestionReader = { id: "fixture", version: "1", read: () => [{ source_row: 1, values: {v: "ok"} }] };
    const result: PipelineResult = await runIngestionPipeline(new Uint8Array([1]), reader, contract);
    if (result.status === "ready") result.gold.records[0].v;
  `,
  );
  execFileSync(
    process.execPath,
    [
      require.resolve("typescript/bin/tsc"),
      "--strict",
      "--noEmit",
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "types.mts",
    ],
    { cwd: consumer, stdio: "inherit" },
  );
  console.log(`Verified ${packed.filename} (${packed.integrity}) from an isolated consumer.`);
} finally {
  await rm(consumer, { recursive: true, force: true });
}
