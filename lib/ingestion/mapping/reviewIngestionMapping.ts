import { getIngestionEngineVersion } from "../getIngestionEngineVersion";
import { hashIngestionValue } from "../hashIngestionValue";
import { captureMappingSource } from "./captureMappingSource";
import { acceptIngestionMapping } from "./acceptIngestionMapping";
import { evaluateMappingRun } from "./evaluateMappingRun";
import { proposeIngestionMapping } from "./proposeIngestionMapping";
import { mappingRecords, type MappingContext, type RunSummary } from "./mappingRecords";
import { mappingRequestSchema, type MappingRequest } from "./mappingRequestSchema";
import { readMappingSource } from "./readMappingSource";

async function review(request: MappingRequest, context: MappingContext) {
  const { scope } = context;
  const records = mappingRecords(context);
  if (request.operation === "inspect")
    return {
      scope,
      operation: request.operation,
      ...(await captureMappingSource(request, context, records)),
    };
  if (request.operation === "propose" || request.operation === "revise")
    return proposeIngestionMapping(request, context, records);
  if (request.operation === "accept") return acceptIngestionMapping(request, context, records);
  const acceptance =
    request.operation === "replay" ? await records.read("acceptance", request.acceptance_id) : null;
  const proposal_id =
    request.operation === "dry_run" ? request.proposal_id : acceptance!.proposal_id;
  const proposal = await records.read("proposal", proposal_id);
  if (
    acceptance &&
    (!proposal.contract ||
      hashIngestionValue(proposal.contract) !== acceptance.contract_sha256 ||
      getIngestionEngineVersion(proposal.contract) !== acceptance.engine_version)
  )
    throw new Error("Mapping not eligible");
  const source_id =
    request.operation === "replay" ? (request.source_id ?? proposal.source_id) : proposal.source_id;
  const source = await readMappingSource(context, records, source_id);
  let previous: RunSummary | undefined;
  const compareTo = acceptance?.run_id ?? proposal.parent_run_id;
  if (compareTo) {
    const { rows_read, rows_held, controls, totals } = await records.read("run", compareTo);
    previous = { rows_read, rows_held, controls, totals };
  }
  const report = await evaluateMappingRun(proposal, source, !!acceptance, previous);
  const run = {
    source_id,
    proposal_id,
    ...report,
    ...(request.operation === "replay" ? { acceptance_id: request.acceptance_id } : {}),
  };
  const run_id = await records.write("run", run);
  return {
    operation: request.operation,
    scope,
    run_id,
    ...run,
    contract: proposal.contract,
    target: proposal.target,
  };
}

type Operation = MappingRequest["operation"];
export type MappingResponse<Op extends Operation = Operation> = Awaited<
  ReturnType<typeof review>
> & { operation: Op };

/** Execute one bounded review step using the host's trusted identity and private artifact store. */
export function reviewIngestionMapping<const Request extends Pick<MappingRequest, "operation">>(
  input: Request,
  context: MappingContext,
): Promise<MappingResponse<Request["operation"]>>;
export function reviewIngestionMapping(
  input: unknown,
  context: MappingContext,
): Promise<MappingResponse>;
export async function reviewIngestionMapping(input: unknown, context: MappingContext) {
  const result = await review(mappingRequestSchema.parse(input), context);
  await context.recheck?.();
  return result;
}
