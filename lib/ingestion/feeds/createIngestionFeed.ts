import { z } from "zod";
import { hashIngestionValue } from "../hashIngestionValue";
import { getIngestionEngineVersion } from "../getIngestionEngineVersion";
import { createFeedStore } from "./createFeedStore";
import { feedOccurrences } from "./feedOccurrences";
import { feedPeriods } from "./feedPeriods";
import {
  coverageSchema,
  eventSchema,
  feedId,
  limits,
  pageSchema,
  rangeSchema,
  registrationSchema,
  versionSchema,
  type Registration,
} from "./feedSchemas";
import { processFeedOccurrence } from "./processFeedOccurrence";
import { readFeedPage } from "./readFeedPage";
import { readFeedPeriod } from "./readFeedPeriod";
import { readFeedReceipt } from "./readFeedReceipt";
import type {
  Delivery,
  FeedContext,
  FeedDependencies,
  LookupOccurrence,
  Period,
  ReadPage,
} from "./types";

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

function single(ctx: FeedContext, period: string) {
  return feedPeriods(ctx.registration, ctx.now(), { from: period, through: period })[0];
}

async function receive(ctx: FeedContext, period: Period, delivery: Delivery, load?: ReadPage) {
  const { event } = delivery;
  if (
    event.source_id !== ctx.registration.source_id ||
    event.feed_id !== ctx.registration.feed_id ||
    event.period !== period.period
  )
    throw new Error("Feed delivery does not match registration or period");
  const history = await feedOccurrences(ctx, period.period, delivery);
  await processFeedOccurrence(ctx, history, event.revision, load);
  return readFeedPeriod(ctx, period);
}

/** Internal Node adapter. Actor and organization come from trusted authentication context. */
export function createIngestionFeed(deps: FeedDependencies, actor: string, organization?: string) {
  async function open(id: string, registration?: Registration): Promise<FeedContext> {
    const scope =
      organization === undefined
        ? `account/${z.uuid().parse(actor).toLowerCase()}`
        : `organization/${z.uuid().parse(organization).toLowerCase()}`;
    const recheck = async () => {
      if ((await deps.authorize(actor, organization)) !== scope)
        throw new Error("Feed access denied");
    };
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
    async register(input: unknown) {
      const registration = registrationSchema.parse(input);
      return describe(await open(registration.feed_id, registration));
    },
    async describe(id: string) {
      return describe(await open(id));
    },
    async onDelivery(input: unknown, load?: ReadPage) {
      const event = eventSchema.parse(input);
      const ctx = await open(event.feed_id);
      return receive(ctx, single(ctx, event.period), { event, via: "event" }, load);
    },
    async backfill(input: unknown, lookup: LookupOccurrence, load?: ReadPage) {
      const range = rangeSchema.parse(input);
      const ctx = await open(range.feed_id);
      const periods = feedPeriods(ctx.registration, ctx.now(), range, limits.backfill_periods);
      const coverage = [];
      for (const period of periods) {
        await ctx.recheck();
        let found: unknown;
        try {
          found = await lookup({
            scope: ctx.scope,
            source_id: ctx.registration.source_id,
            feed_id: range.feed_id,
            period: period.period,
          });
        } catch {
          throw new Error(`Feed lookup failed for ${period.period}. Retry this range.`);
        }
        await ctx.recheck();
        coverage.push(
          found === null
            ? await readFeedPeriod(ctx, period)
            : await receive(
                ctx,
                period,
                { event: eventSchema.parse(found), via: "backfill" },
                load,
              ),
        );
      }
      return coverage;
    },
    async resume(input: unknown, load?: ReadPage) {
      const { feed_id, period, revision } = versionSchema.parse(input);
      const ctx = await open(feed_id);
      const date = single(ctx, period);
      const history = await feedOccurrences(ctx, period);
      await processFeedOccurrence(ctx, history, revision, load, { replay: true });
      return readFeedPeriod(ctx, date);
    },
    async coverage(input: unknown) {
      const range = coverageSchema.parse(input);
      const ctx = await open(range.feed_id);
      const periods = feedPeriods(ctx.registration, ctx.now(), "from" in range ? range : undefined);
      const coverage = [];
      for (const period of periods) coverage.push(await readFeedPeriod(ctx, period));
      return coverage;
    },
    async readPage(input: unknown) {
      const page = pageSchema.parse(input);
      const ctx = await open(page.feed_id);
      return readFeedPage(ctx, single(ctx, page.period), page);
    },
    async receipt(input: unknown) {
      const { feed_id, period, revision } = versionSchema.parse(input);
      const ctx = await open(feed_id);
      return readFeedReceipt(ctx, single(ctx, period), revision);
    },
  };
}
