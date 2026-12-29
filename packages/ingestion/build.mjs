import { execFileSync } from "node:child_process";
import { createRequire, isBuiltin } from "node:module";
import { copyFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const directory = fileURLToPath(new URL(".", import.meta.url));
const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

const result = await build({
  absWorkingDir: directory,
  entryPoints: ["../../lib/ingestion/portableIngestion.ts"],
  outfile: "dist/index.js",
  bundle: true,
  packages: "external",
  platform: "node",
  target: "node22",
  format: "cjs",
  metafile: true,
});

// Ship just the synthetic input so the example also works outside this checkout.
copyFileSync(
  new URL("../../scripts/ingestion-qualification/synthetic-royalty.xlsx", import.meta.url),
  new URL("./dist/synthetic-royalty.xlsx", import.meta.url),
);

// A new reader must declare each new runtime dependency before it enters the distribution.
for (const output of Object.values(result.metafile.outputs)) {
  for (const dependency of output.imports) {
    if (!dependency.external || isBuiltin(dependency.path)) continue;
    const name = dependency.path.match(/^(@[^/]+\/)?[^/]+/)[0];
    if (!Object.hasOwn(manifest.dependencies, name)) {
      throw new Error(`Missing standalone runtime dependency: ${name}`);
    }
    const installed = JSON.parse(
      readFileSync(new URL(`../../node_modules/${name}/package.json`, import.meta.url)),
    );
    if (installed.version !== manifest.dependencies[name]) {
      throw new Error(`Standalone ${name} version must match the API lockfile installation`);
    }
  }
}

execFileSync(
  process.execPath,
  [require.resolve("typescript/bin/tsc"), "-p", "tsconfig.types.json"],
  {
    cwd: directory,
    stdio: "inherit",
  },
);
