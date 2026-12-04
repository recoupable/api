import assert from "node:assert/strict";
import { test } from "vitest";
import { hashIngestionValue } from "../../lib/ingestion/hashIngestionValue.ts";
import { expectedContractDigests, fixture } from "./fixture.mjs";

test("the complete ready and held contracts reproduce distinct pinned receipt digests", async () => {
  for (const state of ["ready", "held"]) {
    const { contract } = await fixture("synthetic-org", "synthetic-key", state === "held");
    assert.equal(hashIngestionValue(contract), expectedContractDigests[state]);
  }
  assert.notEqual(expectedContractDigests.ready, expectedContractDigests.held);
});
