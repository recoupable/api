import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";

let directory;

function configurePrettier(singleQuote) {
  writeFileSync(join(directory, ".prettierrc"), JSON.stringify({ singleQuote }, null, 2) + "\n");
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "cached-check-"));
  for (const file of ["package.json", "pnpm-lock.yaml", ".prettierignore"]) {
    copyFileSync(file, join(directory, file));
  }
  configurePrettier(false);
  // Resolve plugins from the real installation, but keep source files and both caches private.
  const config = pathToFileURL(resolve("eslint.config.js"));
  writeFileSync(join(directory, "eslint.config.js"), `export { default } from "${config}";\n`);
  writeFileSync(join(directory, "example.ts"), 'export const value = "ok";\n');
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function check(command, expectedStatus = 0) {
  const result = spawnSync(process.execPath, [resolve("scripts/cached-check.mjs"), command], {
    cwd: directory,
    env: { ...process.env, PATH: resolve("node_modules/.bin") + delimiter + process.env.PATH },
    encoding: "utf8",
    timeout: 20000,
  });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  expect(result.status, output).toBe(expectedStatus);
  return output;
}

test.each(["lint:check", "format:check"])(
  "%s catches a same-size edit after a cache hit even when the timestamp is unchanged",
  command => {
    const file = join(directory, "example.ts");
    const time = new Date("2024-01-01");
    utimesSync(file, time, time);
    check(command);
    const cache = join(directory, "node_modules/.cache");
    const entries = readdirSync(cache);
    expect(entries).toHaveLength(1);
    expect(readFileSync(join(cache, entries[0]), "utf8")).toContain("example.ts");
    check(command);
    expect(readdirSync(cache)).toEqual(entries);
    writeFileSync(file, "export const value = 'ok';\n");
    utimesSync(file, time, time);
    expect(check(command, 1)).toContain("example.ts");
  },
  30000,
);

test("lint and its autofix honor a changed Prettier config on an unchanged file", () => {
  check("lint:check");
  configurePrettier(true);
  expect(check("lint:check", 1)).toContain("prettier/prettier");
  check("lint");
  expect(readFileSync(join(directory, "example.ts"), "utf8")).toBe("export const value = 'ok';\n");
}, 30000);
