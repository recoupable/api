import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

// Never start a real database here. Stop before psql and check the bounded retry path.
test.each([
  ["collision", 2],
  ["persistent collision", 3],
  ["other startup error", 1],
])("disposable fixture startup handles %s", (scenario, expected) => {
  const dir = mkdtempSync(join(tmpdir(), "ingestion-startup-"));
  try {
    const write = (name, content) =>
      writeFileSync(join(dir, name), "#!/bin/sh\nset -eu\n" + content, { mode: 0o700 });
    write("initdb", "exit 0");
    write(
      "pg_ctl",
      `
      attempts="$(dirname "$0")/attempts"
      echo start >>"$attempts"
      while [ "$1" != "-l" ]; do shift; done
      log="$2"
      if [ "${scenario}" = "persistent collision" ] || { [ "${scenario}" = collision ] && [ "$(wc -l <"$attempts")" -eq 1 ]; }; then
        echo "could not bind IPv4 address: Address already in use" >>"$log"
      else
        echo "unrelated startup failure" >>"$log"
      fi
      exit 1
    `,
    );
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const run = spawnSync("bash", ["scripts/ingestion-qualification/testLocal.sh", ".", commit], {
      env: { PATH: process.env.PATH, PG_BINDIR: dir },
      encoding: "utf8",
    });
    assert.equal(run.status, 1);
    const tries = readFileSync(join(dir, "attempts"), "utf8");
    assert.equal(tries.trim().split("\n").length, expected);
    if (expected < 3) assert.match(run.stderr, /unrelated startup failure/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
