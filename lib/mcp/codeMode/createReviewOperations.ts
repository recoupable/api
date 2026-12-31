import { z } from "zod";
import { processReleaseCaseOperation } from "@/lib/context/processReleaseCaseOperation";
import { releaseCaseOperationSchemas } from "@/lib/context/releaseCaseOperationSchemas";
import { contextToolOperations } from "../oauth/contextToolOperations";
import { CodeModeError } from "./CodeModeError";
import type { CodeModeReviewProfile } from "./getCodeModeReviewProfile";
import type { CodeModeOperation, CodeModeOperations } from "./types";

const [listCases, readCase, readReview, save] = releaseCaseOperationSchemas;
const caseEvidence = z.object({
  request_id: z.uuid(),
  fingerprint: save.shape.fingerprint,
  reviewable: z.boolean(),
});
const visibleCase = caseEvidence.extend({ title: z.string().nullable().optional() });
const listedCases = z.object({
  cases: z.array(z.object({ request_id: z.uuid(), status: z.string().max(64) })).max(50),
});
const savedReview = z.object({
  id: z.uuid(),
  actor_id: z.uuid(),
  decision: z.literal("needs_changes"),
  state: z.literal("saved"),
  stale: z.boolean(),
  note: z.string().max(2000),
  snapshot: caseEvidence,
});
const hidden = { action: true, organization_id: true } as const;

/** Restrict the existing delegated Context operations to the configured synthetic cases. */
export function createReviewOperations(profile: CodeModeReviewProfile): CodeModeOperations {
  const allowed = readCase.shape.request_id.refine(id => profile.requestIds.includes(id));
  const catalog = new Map<string, CodeModeOperation>();
  catalog.set(contextToolOperations.list_release_cases.name, {
    description:
      "List enrolled release cases among the latest 50 in this workspace. Use a request_id to read its title and current evidence before reviewing.",
    schema: listCases.omit({ ...hidden, after_id: true }),
    example: "async r => r.read('list_music_release_cases', {})",
    context: true,
    async read(_args, _extra, { actor, owner }) {
      const { callContextRpc } = await import("@/lib/supabase/context_requests/callContextRpc");
      const operation = listCases.parse({ action: "list_release_cases", organization_id: owner });
      const { cases } = listedCases.parse(
        await processReleaseCaseOperation(actor, owner, operation, callContextRpc),
      );
      return { cases: cases.filter(item => profile.requestIds.includes(item.request_id)) };
    },
  });
  catalog.set(contextToolOperations.read_release_case.name, {
    description:
      "Read the release metadata case, current fingerprint, workspace, actor and reviewability.",
    schema: readCase.omit(hidden).extend({ request_id: allowed }),
    example: "async (r,p) => r.read('read_music_release_case', {request_id:p.request_id})",
    context: true,
    async read(args, _extra, { actor, owner }) {
      const { callContextRpc } = await import("@/lib/supabase/context_requests/callContextRpc");
      const operation = readCase.parse({
        ...args,
        action: "read_release_case",
        organization_id: owner,
      });
      const data = visibleCase.parse(
        await processReleaseCaseOperation(actor, owner, operation, callContextRpc),
      );
      if (data.request_id !== operation.request_id) throw new CodeModeError("denied");
      return { ...data, actor_id: actor, organization_id: owner };
    },
  });
  catalog.set(contextToolOperations.read_release_case_review.name, {
    description:
      "Reopen a saved release review by its readbackRef. Check the actor, organization, decision, fingerprint, note and stale flag.",
    schema: readReview.omit(hidden),
    example: "async (r,p) => r.read('read_music_release_case_review', {review_id:p.readbackRef})",
    context: true,
    async read(args, _extra, { actor, owner }) {
      const { callContextRpc } = await import("@/lib/supabase/context_requests/callContextRpc");
      const operation = readReview.parse({
        ...args,
        action: "read_release_case_review",
        organization_id: owner,
      });
      const { snapshot, ...review } = savedReview.parse(
        await processReleaseCaseOperation(actor, owner, operation, callContextRpc),
      );
      if (
        review.id !== operation.review_id ||
        review.actor_id !== actor ||
        !snapshot.reviewable ||
        !profile.requestIds.includes(snapshot.request_id)
      )
        throw new CodeModeError("denied");
      return {
        ...review,
        request_id: snapshot.request_id,
        fingerprint: snapshot.fingerprint,
        organization_id: owner,
      };
    },
  });
  if (profile.mode === "review") {
    catalog.set(contextToolOperations.review_release_case.name, {
      effect: "write",
      description:
        "Record needs_changes on a reviewable release metadata case using its current fingerprint. No rights or distribution approval. Retain a separate execute requestKey and stable step key.",
      schema: save.omit({ ...hidden, idempotency_key: true }).extend({
        request_id: allowed,
        decision: z.literal("needs_changes"),
      }),
      example:
        "async (r,p) => r.act('record_music_release_case_review', {request_id:p.request_id, fingerprint:p.fingerprint, decision:'needs_changes', note:p.note}, {requestKey:p.stepKey})",
    });
  }
  return catalog;
}
