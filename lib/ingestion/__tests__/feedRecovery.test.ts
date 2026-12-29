import { describe, expect, it, vi } from "vitest";
import { actor, feedFixtures, key, org, range, registration } from "./feedFixtures";
import { feedHarness } from "./feedHarness";

describe("feed recovery boundaries", () => {
  it.each(["fetch", "size", "digest"])(
    "pauses on a page %s failure before fetching later pages",
    async failure => {
      const h = feedHarness();
      const feed = h.open();
      await feed.register(registration);
      const first = feedFixtures();
      await feed.onDelivery(first.event, first.load);
      const next = feedFixtures(2, key.period, [
        '{"station":"A","mm":1}\n',
        '{"station":"B","mm":2}\n',
        '{"station":"C","mm":3}\n',
      ]);
      const requested: number[] = [];
      const held = await feed.onDelivery(next.event, async ({ page }) => {
        requested.push(page);
        if (page !== 1) return next.chunks[page];
        if (failure === "fetch") throw new Error("Interrupted fetch");
        if (failure === "size") return next.chunks[page].subarray(1);
        return Buffer.alloc(next.chunks[page].length);
      });
      expect(requested).toEqual([0, 1]);
      expect(held).toMatchObject({
        status: "held",
        reason: failure === "fetch" ? "PAGE_UNAVAILABLE" : "PAGE_MISMATCH",
        accepted: { revision: 1 },
        latest: { resumable: true, pages_completed: 1, next_page: 1 },
      });
      const version = { ...key, revision: 2 };
      const reopened = h.open();
      expect(await reopened.receipt(version)).toMatchObject({
        checkpoints: [{ page: 0 }],
        pending: { page: 1 },
      });
      expect(await reopened.resume(version, next.load)).toMatchObject({
        accepted: { revision: 2, pages_completed: 3, actual_sha256: next.event.source_sha256 },
      });
      expect(next.load.mock.calls.map(([p]) => p.page)).toEqual([1, 2]);
    },
  );

  it("stops a backfill if access changes during a lookup, before recording the result", async () => {
    const h = feedHarness();
    const feed = h.open(actor, org);
    await feed.register(registration);
    const { event, load } = feedFixtures();
    const lookup = vi.fn(async () => {
      h.allow(false);
      return event;
    });
    await expect(feed.backfill({ ...range, through: "2026-01-02" }, lookup, load)).rejects.toThrow(
      /denied/i,
    );
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(load).not.toHaveBeenCalled();
    h.allow(true);
    expect(await feed.coverage(range)).toMatchObject([{ occurrences: [] }]);
  });
});
