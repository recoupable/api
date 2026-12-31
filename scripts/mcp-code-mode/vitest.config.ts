import path from "node:path";
import { defineConfig } from "vitest/config";

// Run explicitly against the local database repository's disposable fixture.
export default defineConfig({
  envDir: false,
  resolve: { alias: { "@": path.resolve(__dirname, "../..") } },
  test: {
    include: ["scripts/mcp-code-mode/review.postgres.ts"],
    minWorkers: 1,
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
