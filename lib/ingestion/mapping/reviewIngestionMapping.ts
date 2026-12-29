import { getIngestionEngineVersion } from "../getIngestionEngineVersion";
import { INGESTION_REVIEW_LIMIT } from "../const";
import { hashIngestionValue } from "../hashIngestionValue";
import { captureMappingSource } from "./captureMappingSource";
import { draftIngestionMapping } from "./draftIngestionMapping";
import { evaluateMappingRun } from "./evaluateMappingRun";
import { inspectIngestionSource } from "./inspectIngestionSource";
import {
  mappingRecords,
  type MappingContext,
  type Proposal,
  type RunSummary,
} from "./mappingRecords";
import { mappingRequestSchema, type MappingRequest } from "./mappingRequestSchema";
import { readMappingSource } from "./readMappingSource";

async function review(request: MappingRequest, context: MappingContext) {
  const { actor, scope } = context;
  const records = mappingRecords(context);
  if (request.operation === "inspect")
    return {
      scope,
      operation: request.operation,
      ...(await captureMappingSource(request, context, records)),
    };
  if (request.operation === "propose" || request.operation === "revise") {
    const { target, operation } = request;
    const prior = request.operation === "revise" ? await records.read("run", request.run_id) : null;
    if (
      prior &&
      (await records.read("proposal", prior.proposal_id)).target.version === target.version
    )
      throw new Error("New mapping version required");
    const source_id = request.operation === "propose" ? request.source_id : prior!.source_id;
    const { bytes, format } = await readMappingSource(context, records, source_id);
    const tables = await inspectIngestionSource(bytes, format, target);
    const draft = draftIngestionMapping(format, tables, target);
    const proposal: Proposal = {
      actor,
      decision: operation,
      source_id,
      target,
      ...draft,
      ...(request.operation === "revise"
        ? { parent_run_id: request.run_id, reason: request.reason }
        : {}),
    };
    const proposal_id = await records.write("proposal", proposal);
    return {
      operation,
      proposal_id,
      scope,
      ...proposal,
      tables,
      questions: proposal.questions.slice(0, INGESTION_REVIEW_LIMIT),
      question_count: proposal.questions.length,
    };
  }
  if (request.operation === "accept") {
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
    const acceptance_id = await records.write("acceptance", decision);
    return { scope, acceptance_id, ...decision };
  }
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
