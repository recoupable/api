import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const [command, ...extra] = process.argv.slice(2);
if (!["lint", "lint:check", "format:check"].includes(command) || extra.length) {
  console.error("Usage: node scripts/cached-check.mjs <lint|lint:check|format:check>");
  process.exit(2);
}

// ESLint's own cache key misses the settings read separately by eslint-plugin-prettier.
const key = createHash("sha256").update(process.version);
for (const file of [".prettierrc", ".prettierignore", "eslint.config.js", "pnpm-lock.yaml"]) {
  key.update("\0").update(readFileSync(file));
}
const tool = command === "format:check" ? "prettier" : "eslint";
const cache = `node_modules/.cache/${tool}-${key.digest("hex")}`;
const { error, status } = spawnSync(
  "pnpm",
  ["run", command, "--cache", "--cache-strategy", "content", "--cache-location", cache],
  { stdio: "inherit" },
);
if (error) throw error;
process.exitCode = status ?? 1;
