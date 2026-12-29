import { createFeedAccess } from "./createFeedAccess";
import { createFeedIntake } from "./createFeedIntake";
import { feedPeriods } from "./feedPeriods";
import { coverageSchema, pageSchema, versionSchema } from "./feedSchemas";
import { readFeedPage } from "./readFeedPage";
import { readFeedPeriod } from "./readFeedPeriod";
import { readFeedReceipt } from "./readFeedReceipt";
import type { FeedDependencies } from "./types";

/** Internal Node adapter. Actor and organization come from trusted authentication context. */
export function createIngestionFeed(deps: FeedDependencies, actor: string, organization?: string) {
  const access = createFeedAccess(deps, actor, organization);
  return {
    register: access.register,
    describe: access.describe,
    ...createFeedIntake(access),
    async coverage(input: unknown) {
      const range = coverageSchema.parse(input);
      const ctx = await access.open(range.feed_id);
      const periods = feedPeriods(ctx.registration, ctx.now(), "from" in range ? range : undefined);
      const coverage = [];
      for (const period of periods) coverage.push(await readFeedPeriod(ctx, period));
      return coverage;
    },
    async readPage(input: unknown) {
      const page = pageSchema.parse(input);
      const { ctx, date } = await access.forPeriod(page.feed_id, page.period);
      return readFeedPage(ctx, date, page);
    },
    async receipt(input: unknown) {
      const { feed_id, period, revision } = versionSchema.parse(input);
      const { ctx, date } = await access.forPeriod(feed_id, period);
      return readFeedReceipt(ctx, date, revision);
    },
  };
}
