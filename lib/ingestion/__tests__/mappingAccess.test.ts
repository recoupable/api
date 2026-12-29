import { describe, expect, it, vi } from "vitest";
import { mappingHarness, organization, other, owner } from "./mappingHarness";
import { processIngestionOperation } from "../processIngestionOperation";
import { authorizeIngestionScope } from "../authorizeIngestionScope";
import { reviewIngestionMapping, type MappingResponse } from "../portableIngestion";

const memberships = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/supabase/account_organization_ids/getAccountOrganizations", () => ({
  getAccountOrganizations: async (p: { accountId: string; organizationId: string }) =>
    memberships.has(p.accountId + "/" + p.organizationId) ? [p] : [],
}));

const target = {
  version: "1",
  fields: [
    { name: "stock", type: "integer", source: "Qty", unit: "items", evidence_ref: "SKU register" },
  ],
};

describe("mapping acceptance authority", () => {
  it("checks the exact organization and rechecks current access even with all receipt IDs", async () => {
    const { deps, inline } = mappingHarness();
    await expect(deps.authorize(owner, other)).rejects.toThrow("Access denied");
    deps.authorize = authorizeIngestionScope;
    memberships.add(owner + "/" + organization);
    const call = (actor: string, request: unknown, organization_id = organization) =>
      processIngestionOperation(actor, { action: "mapping", request, organization_id }, deps);
    const inspect = { operation: "inspect", source: inline("Qty\n4") };
    await expect(call(owner, inspect, other)).rejects.toThrow("Access denied");
    expect(deps.store.create).not.toHaveBeenCalled();
    const { source_id } = (await call(owner, inspect)) as MappingResponse<"inspect">;
    const proposal = { operation: "propose", source_id, target };
    const { proposal_id } = (await call(owner, proposal)) as MappingResponse<"propose">;
    const dry = { operation: "dry_run", proposal_id };
    const { run_id } = (await call(owner, dry)) as MappingResponse<"dry_run">;
    const accept = { operation: "accept", run_id, reason: "Checked the inventory register" };
    await expect(call(other, accept)).rejects.toThrow("Access denied");
    memberships.add(other + "/" + organization);
    const check = vi.fn(async () => false);
    deps.authorizeMappingAcceptance = check;
    await expect(call(other, { ...accept, authorizeAcceptance: true })).rejects.toThrow();
    expect(check).not.toHaveBeenCalled();
    await expect(call(other, accept)).rejects.toThrow("Access denied");
    check.mockResolvedValueOnce(true);
    const decision = (await call(other, accept)) as MappingResponse<"accept">;
    expect(decision).toMatchObject({ actor: other, scope: "organization/" + organization });
    const replay = { operation: "replay", acceptance_id: decision.acceptance_id };
    const run = (await call(owner, replay)) as MappingResponse<"replay">;
    expect(run.status).toBe("ready");
    const create = {
      action: "create",
      organization_id: organization,
      source: { kind: "reviewed", run_id: run.run_id },
      contract: run.contract,
      idempotency_key: "inventory",
    };
    memberships.delete(other + "/" + organization);
    await expect(call(other, replay)).rejects.toThrow("Access denied");
    await expect(processIngestionOperation(other, create, deps)).rejects.toThrow("Access denied");
    expect(deps.dispatch).not.toHaveBeenCalled();
    await expect(processIngestionOperation(owner, create, deps)).resolves.toMatchObject({
      status: "queued",
    });
    expect(deps.dispatch).toHaveBeenCalledTimes(1);
    memberships.clear();
  });

  it("allows a trusted host to require independent evidence and actor permission before acceptance", async () => {
    const { review, inline, objects, context } = mappingHarness();
    const { source_id } = await review({ operation: "inspect", source: inline("Qty\n4") });
    const { proposal_id } = await review({ operation: "propose", source_id, target });
    const { run_id } = await review({ operation: "dry_run", proposal_id });
    const request = { operation: "accept" as const, run_id, reason: "Reviewed stock units" };
    const authorizeAcceptance = vi.fn(async () => false);
    const host = { ...context, authorizeAcceptance };
    await expect(reviewIngestionMapping(request, host)).rejects.toThrow("Access denied");
    expect([...objects.keys()].some(key => key.includes("/acceptance/"))).toBe(false);
    expect(authorizeAcceptance).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: owner,
        scope: context.scope,
        run_id,
        proposal_id,
        source_id,
        target: expect.objectContaining({ fields: [expect.objectContaining(target.fields[0])] }),
      }),
    );
    authorizeAcceptance.mockResolvedValueOnce(true);
    const accepted = await reviewIngestionMapping(request, host);
    expect(accepted.actor).toBe(owner);
  });
});
