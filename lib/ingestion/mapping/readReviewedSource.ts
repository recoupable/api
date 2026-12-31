import { hashIngestionValue } from "../hashIngestionValue";
import { getIngestionEngineVersion } from "../getIngestionEngineVersion";
import type { IngestionContract } from "../types";
import { mappingRecords, type MappingContext } from "./mappingRecords";
import { readMappingSource } from "./readMappingSource";

/** Admit only an accepted, compatible replay of the exact contract and retained original. */
export async function readReviewedSource(
  context: MappingContext,
  runId: string,
  contract: IngestionContract,
) {
  const records = mappingRecords(context);
  const run = await records.read("run", runId);
  if (
    run.status !== "ready" ||
    !run.acceptance_id ||
    run.contract_sha256 !== hashIngestionValue(contract) ||
    run.engine_version !== getIngestionEngineVersion(contract)
  )
    throw new Error("Mapping not eligible");
  const decision = await records.read("acceptance", run.acceptance_id);
  if (
    decision.proposal_id !== run.proposal_id ||
    decision.contract_sha256 !== run.contract_sha256 ||
    decision.engine_version !== run.engine_version
  )
    throw new Error("Mapping not eligible");
  const source = await readMappingSource(context, records, run.source_id);
  if (source.source_sha256 !== run.source_sha256)
    throw new Error("Original integrity check failed");
  return source;
}
