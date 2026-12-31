import { draftIngestionMapping } from "./draftIngestionMapping";
import { inspectIngestionSource } from "./inspectIngestionSource";
import { readMappingSource } from "./readMappingSource";
import { INGESTION_REVIEW_LIMIT } from "../const";
import type { MappingContext, Proposal, ReviewStore } from "./mappingRecords";
import type { MappingRequest } from "./mappingRequestSchema";

/** Bind a proposal to an inspected original and retain the preceding run for a revision. */
export async function proposeIngestionMapping(
  request: Extract<MappingRequest, { operation: "propose" | "revise" }>,
  context: MappingContext,
  records: ReviewStore,
) {
  const { actor, scope } = context;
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
