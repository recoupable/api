import { getIngestionEngineVersion } from "../getIngestionEngineVersion";
import { hashIngestionValue } from "../hashIngestionValue";
import type { MappingContext, ReviewStore } from "./mappingRecords";
import type { MappingRequest } from "./mappingRequestSchema";

/** Only an eligible dry run of this exact version can become an approval. */
export async function acceptIngestionMapping(
  request: Extract<MappingRequest, { operation: "accept" }>,
  context: MappingContext,
  records: ReviewStore,
) {
  const { actor, scope } = context;
  const run = await records.read("run", request.run_id);
  const proposal = await records.read("proposal", run.proposal_id);
  const { contract } = proposal;
  if (
    run.status !== "eligible" ||
    run.acceptance_id ||
    run.source_id !== proposal.source_id ||
    !contract ||
    !run.engine_version ||
    !run.contract_sha256 ||
    run.engine_version !== getIngestionEngineVersion(contract) ||
    hashIngestionValue(contract) !== run.contract_sha256
  )
    throw new Error("Mapping not eligible");
  const decision = {
    ...request,
    decision: "accept" as const,
    actor,
    source_id: run.source_id,
    proposal_id: run.proposal_id,
    version: contract.version,
    contract_sha256: run.contract_sha256,
    engine_version: run.engine_version,
  };
  if (
    context.authorizeAcceptance &&
    (await context.authorizeAcceptance({
      ...decision,
      scope,
      target: proposal.target,
      contract,
    })) !== true
  )
    throw new Error("Access denied");
  const acceptance_id = await records.write("acceptance", decision);
  return { scope, acceptance_id, ...decision };
}
