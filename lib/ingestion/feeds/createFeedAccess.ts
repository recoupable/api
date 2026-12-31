import { z } from "zod";
import { hashIngestionValue } from "../hashIngestionValue";
import { getIngestionEngineVersion } from "../getIngestionEngineVersion";
import { createFeedStore } from "./createFeedStore";
import { feedPeriods } from "./feedPeriods";
import { feedId, limits, registrationSchema, type Registration } from "./feedSchemas";
import type { FeedContext, FeedDependencies } from "./types";

const savedSchema = z.strictObject({
  registration: registrationSchema,
  engine_version: z.string(),
  limits: z.record(z.string(), z.int().positive()),
});

function describe(ctx: FeedContext) {
  return {
    ...ctx.registration,
    scope: ctx.scope,
    limits: { ...limits },
    engine_version: getIngestionEngineVersion(ctx.registration.contract),
    contract_sha256: hashIngestionValue(ctx.registration.contract),
  };
}

/** Bind immutable feed registrations to canonical authenticated identities, rechecking membership on use. */
export function createFeedAccess(deps: FeedDependencies, actor: string, organization?: string) {
  const accountId = z.uuid().parse(actor).toLowerCase();
  const orgId = z.uuid().optional().parse(organization)?.toLowerCase();
  const scope = orgId ? `organization/${orgId}` : `account/${accountId}`;
  async function recheck() {
    if ((await deps.authorize(accountId, orgId)) !== scope) throw new Error("Feed access denied");
  }
  async function open(id: string, registration?: Registration): Promise<FeedContext> {
    await recheck();
    const store = createFeedStore(deps.store, `${scope}/feeds/v1/${feedId.parse(id)}`);
    const key = "registration.json";
    if (registration)
      await store.claim(key, {
        registration,
        engine_version: getIngestionEngineVersion(registration.contract),
        limits,
      });
    const saved = await store.read(key, savedSchema);
    if (!saved) throw new Error("Feed not found");
    if (
      saved.registration.feed_id !== id ||
      hashIngestionValue(saved.limits) !== hashIngestionValue(limits) ||
      saved.engine_version !== getIngestionEngineVersion(saved.registration.contract)
    )
      throw new Error("Feed processor version unavailable");
    if (registration && hashIngestionValue(saved.registration) !== hashIngestionValue(registration))
      throw new Error("Feed registration conflict");
    await recheck();
    return {
      registration: saved.registration,
      registration_sha256: hashIngestionValue(saved),
      store,
      scope,
      recheck,
      now: deps.now ?? (() => new Date()),
    };
  }

  return {
    open,
    async forPeriod(id: string, period: string) {
      const ctx = await open(id);
      const [date] = feedPeriods(ctx.registration, ctx.now(), { from: period, through: period });
      return { ctx, date };
    },
    async register(input: unknown) {
      const registration = registrationSchema.parse(input);
      return describe(await open(registration.feed_id, registration));
    },
    async describe(id: string) {
      return describe(await open(id));
    },
  };
}
