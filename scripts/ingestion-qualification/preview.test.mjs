import { test } from "vitest";
import assert from "node:assert/strict";
import { verifyPreview } from "./verifyPreview.mjs";

const sha = "1".repeat(40);
const deployment = {
  id: "dpl_example",
  name: "api",
  url: "api-example01-recoup.vercel.app",
  meta: { githubCommitOrg: "recoupable", githubCommitRepo: "api", githubCommitSha: sha },
  target: null,
  readyState: "READY",
};

test("uses the immutable preview hostname from the requested deployment", () => {
  assert.equal(verifyPreview(deployment, deployment.id, sha), "https://" + deployment.url);
});

test("refuses production, stale code and unrelated hosts before sending credentials", () => {
  for (const change of [
    { target: "production" },
    { readyState: "ERROR" },
    { id: "dpl_somewhere_else" },
    { meta: { ...deployment.meta, githubCommitSha: "2".repeat(40) } },
    { meta: { ...deployment.meta, githubCommitOrg: "other" } },
    { meta: { ...deployment.meta, githubCommitRepo: "other" } },
    { url: "api-example01-recoup.vercel.app.invalid" },
  ]) {
    assert.throws(() => verifyPreview({ ...deployment, ...change }, deployment.id, sha));
  }
});
