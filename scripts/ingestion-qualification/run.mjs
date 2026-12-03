import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expected, expectedContractDigests, fixture } from "./fixture.mjs";
import { resolvePreview } from "./resolvePreview.mjs";

function check(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { code: "INGESTION_CHECK_FAILED" });
}

const digest = value => createHash("sha256").update(value).digest("hex");

async function main() {
  const [mode, deployment, commit] = process.argv.slice(2);
  check(
    ["check", "run"].includes(mode) && deployment && commit,
    "Usage: node scripts/ingestion-qualification/run.mjs <check|run> <deployment ID> <commit SHA>",
  );
  const origin = resolvePreview(deployment, commit);
  const previewHeaders = {};
  if (process.env.INGESTION_QUALIFICATION_VERCEL_BYPASS)
    previewHeaders["x-vercel-protection-bypass"] =
      process.env.INGESTION_QUALIFICATION_VERCEL_BYPASS;

  async function http({ params = {}, key, body, statuses }) {
    const url = new URL("/api/ingestion", origin);
    url.search = new URLSearchParams(params);
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        ...previewHeaders,
        ...(key && { "x-api-key": key }),
        ...(body && { "content-type": "application/json" }),
      },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    check(statuses.includes(response.status), "Unexpected HTTP status " + response.status);
    const cache = response.headers.get("cache-control") ?? "";
    check(
      cache.includes("private") && cache.includes("no-store"),
      "Expected a private, uncached API response",
    );
    return { status: response.status, body: await response.json() };
  }

  const probe = await http({ statuses: [401, 404] });
  const disabled = probe.status === 404;
  check(
    disabled
      ? probe.body.error === "Ingestion unavailable"
      : probe.body.error === "Exactly one of x-api-key or Authorization must be provided",
    "The deployment did not return the API ingestion gate",
  );
  console.log(
    JSON.stringify({ deployment, commit, gate: disabled ? "disabled" : "authentication_required" }),
  );
  if (mode === "check") return;
  check(!disabled, "Enable only the isolated qualification preview before running synthetic jobs");

  const organization = process.env.INGESTION_QUALIFICATION_ORG;
  const key = process.env.INGESTION_QUALIFICATION_MEMBER_KEY;
  const outsider = process.env.INGESTION_QUALIFICATION_NONMEMBER_KEY;
  check(
    organization && key && outsider && key !== outsider,
    "Set a synthetic organization and two distinct ordinary-account API keys",
  );
  const query = { organization_id: organization };
  await http({
    params: { ...query, action: "datasets", limit: 1 },
    key: outsider,
    statuses: [403],
  });

  const client = new Client({ name: "recoup-ingestion-qualification", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", origin), {
    requestInit: { headers: { ...previewHeaders, Authorization: "Bearer " + key } },
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      check(url.origin === origin, "Refusing an MCP request outside the selected preview");
      return fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(30000) });
    },
  });
  try {
    await client.connect(transport);
    async function readMcp(args) {
      const result = await client.callTool({ name: "ingestion", arguments: { ...query, ...args } });
      check(
        !result.isError && result.content[0]?.type === "text",
        "Standard MCP ingestion call failed",
      );
      return JSON.parse(result.content[0].text);
    }
    await readMcp({ action: "datasets", limit: 1 });
    for (const state of ["ready", "held"]) {
      const body = await fixture(
        organization,
        deployment + "-inventory-" + state,
        state === "held",
      );
      const submit = async () => (await http({ key, body, statuses: [202] })).body;
      const first = await submit();
      const repeat = await submit();
      check(
        typeof first.job_id === "string" &&
          /^[a-f0-9]{64}$/.test(first.job_id) &&
          repeat.job_id === first.job_id &&
          first.dataset_id &&
          repeat.dataset_id === first.dataset_id,
        "Submission replay changed the job or dataset",
      );
      const params = { ...query, job_id: first.job_id };
      const deadline = Date.now() + 180000;
      let evidence;
      do {
        evidence = (await http({ params, key, statuses: [200] })).body;
        if (evidence.status !== "queued") break;
        await sleep(2000);
      } while (Date.now() < deadline);
      check(
        evidence.status === state && evidence.engine_version === "2" && evidence.rows_read === 2,
        "Expected a completed version 2 workbook in state " + state,
      );
      check(
        evidence.source_sha256 === digest(Buffer.from(body.source.content_base64, "base64")),
        "Stored original does not match the submitted workbook",
      );
      check(
        evidence.contract_sha256 === expectedContractDigests[state],
        "HTTP receipt does not match the complete submitted transformation contract",
      );
      check(
        evidence.controls.some(
          c =>
            c.source_sheet === "Summary" &&
            c.source_cell === "B1" &&
            c.expected === "10" &&
            c.actual === "10" &&
            c.passed,
        ),
        "Missing reconciled source control",
      );
      const mcpEvidence = await readMcp({ action: "read", job_id: first.job_id });
      check(
        mcpEvidence.contract_sha256 === expectedContractDigests[state],
        "MCP receipt does not match the complete submitted transformation contract",
      );
      check(
        isDeepStrictEqual(mcpEvidence, evidence),
        "MCP and HTTP returned different completion receipts",
      );
      await http({ params, key: outsider, statuses: [403] });
      await http({ params: { ...params, stage: "bronze" }, key: outsider, statuses: [403] });
      if (state === "ready") {
        const { artifact } = await readMcp({
          action: "artifact",
          job_id: first.job_id,
          stage: "gold",
        });
        check(
          artifact.contract_version === body.contract.version &&
            artifact.engine_version === "2" &&
            isDeepStrictEqual(artifact.records, expected) &&
            digest(JSON.stringify(artifact)) === evidence.gold_sha256,
          "Gold digest, contract version or rows differ from the expected fixture",
        );
        const page = await readMcp({
          action: "records",
          dataset_id: first.dataset_id,
          job_id: first.job_id,
        });
        check(
          isDeepStrictEqual(
            page.records,
            expected.map((record, i) => ({ row_number: i + 1, record })),
          ) &&
            page.gold_sha256 === evidence.gold_sha256 &&
            page.next_after === null,
          "Catalog readback differs from gold",
        );
      } else {
        check(
          evidence.rows_output === 0 &&
            evidence.gold_sha256 === null &&
            evidence.controls.some(c => c.expected === "11" && c.actual === "10" && !c.passed),
          "Unbalanced input did not hold the output",
        );
        await http({ params: { ...params, stage: "gold" }, key, statuses: [409] });
        await http({
          params: { ...params, action: "records", dataset_id: first.dataset_id },
          key,
          statuses: [409],
        });
      }
      console.log(
        JSON.stringify({
          deployment,
          commit,
          state,
          job: first.job_id,
          source: evidence.source_sha256,
          contract: evidence.contract_sha256,
          gold: evidence.gold_sha256,
          engine: evidence.engine_version,
        }),
      );
    }
  } finally {
    await client.close();
  }
}

main().catch(error => {
  // Print local qualification failures only. Third-party errors can contain request details.
  const message =
    error instanceof Error && error.code === "INGESTION_CHECK_FAILED"
      ? error.message
      : "Preview qualification failed. Inspect the deployment, access and operator configuration.";
  console.error(message);
  process.exitCode = 1;
});
