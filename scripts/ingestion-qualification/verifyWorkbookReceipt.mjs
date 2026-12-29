import { hash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { check } from "./check.mjs";
import { expectedContractDigests } from "./fixture.mjs";

export function verifyWorkbookReceipt({ state, first, body, evidence, mcpEvidence }) {
  check(evidence.job_id === first.job_id, "The receipt belongs to a different job");
  check(
    evidence.status === state &&
      evidence.engine_version === "2" &&
      evidence.rows_read === 2 &&
      evidence.rows_output === (state === "ready" ? 2 : 0),
    "Expected a completed version 2 workbook in state " + state,
  );
  check(
    evidence.source_sha256 === hash("sha256", Buffer.from(body.source.content_base64, "base64")),
    "Stored original does not match the submitted workbook",
  );
  check(
    evidence.contract_sha256 === expectedContractDigests[state],
    "HTTP receipt does not match the complete submitted transformation contract",
  );
  check(
    evidence.controls.some(
      c =>
        c.field === "units" &&
        c.source_sheet === "Summary" &&
        c.source_cell === "B1" &&
        c.expected === "10" &&
        c.actual === "10" &&
        c.passed,
    ),
    "Missing reconciled source control",
  );
  check(
    mcpEvidence.contract_sha256 === expectedContractDigests[state],
    "MCP receipt does not match the complete submitted transformation contract",
  );
  check(
    isDeepStrictEqual(mcpEvidence, evidence),
    "MCP and HTTP returned different completion receipts",
  );
}
