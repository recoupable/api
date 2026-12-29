import { describe, it, expect, vi } from "vitest";
import { actor, other, org, registration, feedFixtures, key, range } from "./feedFixtures";
import { feedHarness } from "./feedHarness";
import { emptyFeedEvent } from "./emptyFeedEvent";
import type { SourceRequest } from "../feeds/types";

describe("recurring ingestion", () => {
  it("registers an immutable scoped source and distinguishes expected, late and missing periods", async () => {
    const h = feedHarness();
    const feed = h.open();
    const registered = await feed.register(registration);
    expect(registered).toMatchObject({
      ...registration,
      scope: `account/${actor}`,
      engine_version: "1",
      contract_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      limits: { page_bytes: 262144, pages: 64 },
    });
    expect(await h.open().register(registration)).toEqual(registered);
    expect(await h.open().describe("gauges")).toEqual(registered);
    await expect(feed.register({ ...registration, source_id: "changed" })).rejects.toThrow(
      /conflict/i,
    );
    h.at("2026-01-01T08:59:59Z");
    expect(await feed.coverage({ feed_id: "gauges" })).toMatchObject([{ status: "pending" }]);
    h.at("2026-01-01T10:00:00Z");
    expect(await feed.coverage(range)).toMatchObject([
      { status: "late", due_at: "2026-01-01T09:00:00.000Z" },
    ]);
    h.at("2026-01-01T15:00:00Z");
    expect(await feed.coverage(range)).toMatchObject([
      { status: "missing", recovery: expect.stringMatching(/backfill/i) },
    ]);
    h.at("2026-01-05T12:00:00Z");
    expect((await feed.coverage({ feed_id: "gauges" })).map(p => p.period)).toEqual([
      "2026-01-02",
      "2026-01-03",
      "2026-01-04",
      "2026-01-05",
    ]);
  });

  it("commits one population under duplicate events, explicit backfill and out-of-order corrections", async () => {
    const { open, objects } = feedHarness();
    const feed = open();
    await feed.register(registration);
    const { event, load, chunks } = feedFixtures(3);
    await Promise.all([feed.onDelivery(event, load), open().onDelivery(event, load)]);
    const before = objects.size;
    const offline = vi.fn(async () => {
      throw new Error("must not reacquire");
    });
    const replay = await open().onDelivery(event, offline);
    expect(replay).toMatchObject({
      status: "accepted",
      accepted: {
        revision: 3,
        source_version: "snapshot-3",
        source_sha256: event.source_sha256,
        rows: 2,
        pages_completed: 2,
        via: "event",
        arrived_late: true,
      },
      occurrences: [expect.objectContaining({ revision: 3 })],
    });
    expect(await feed.backfill(range, async () => event, offline)).toEqual([replay]);
    expect(objects.size).toBe(before);
    expect(offline).not.toHaveBeenCalled();
    const old = feedFixtures(1, key.period, ['{"station":"old","mm":9}\n']);
    const seen = await open().onDelivery(old.event, old.load);
    expect(seen.accepted?.revision).toBe(3);
    expect(seen.occurrences).toHaveLength(2);
    const page = { ...key, revision: 3, page: 0 };
    expect(Buffer.from(await open().readPage({ ...page, stage: "bronze" }))).toEqual(chunks[0]);
    const gold = await open().readPage({ ...page, stage: "gold" });
    expect(JSON.parse(Buffer.from(gold).toString()).records).toEqual([
      { site: "001", rain: "0.1" },
    ]);
    await expect(feed.readPage({ ...page, revision: 1, stage: "gold" })).rejects.toThrow(
      /accepted/i,
    );
    await expect(feed.onDelivery({ ...event, expected_rows: 1 }, load)).rejects.toThrow(
      /conflict/i,
    );
    await expect(feed.onDelivery({ ...event, revision: 4 }, load)).rejects.toThrow(/conflict/i);
    await expect(feed.onDelivery({ ...event, source_version: "collision" }, load)).rejects.toThrow(
      /conflict/i,
    );
  });

  it("preserves accepted pages through an outage, resumes only missing bytes and prevents mixed reads", async () => {
    const h = feedHarness();
    const feed = h.open();
    await feed.register(registration);
    const v1 = feedFixtures();
    await feed.onDelivery(v1.event, v1.load);
    const next = feedFixtures(2, key.period, [
      '{"station":"x","mm":3}\n',
      '{"station":"y","mm":4}\n',
    ]);
    const load = vi.fn(async ({ page }: { page: number }) => {
      if (page === 1) throw new Error("provider private details");
      return next.chunks[page];
    });
    await feed.onDelivery(next.event, load);
    const [view] = await h.open().coverage(range);
    expect(view).toMatchObject({
      status: "held",
      accepted: { revision: 1 },
      reason: "PAGE_UNAVAILABLE",
      recovery: expect.stringMatching(/resume/i),
      latest: { revision: 2, pages_completed: 1, pages_expected: 2, next_page: 1 },
    });
    expect(JSON.stringify(view)).not.toContain("private details");
    const page = { ...key, revision: 1, stage: "gold", page: 0 };
    await expect(feed.readPage(page)).resolves.toBeInstanceOf(Uint8Array);
    await expect(feed.readPage({ ...page, revision: 2 })).rejects.toThrow(/accepted/i);
    const done = await h.open().resume({ ...key, revision: 2 }, next.load);
    expect(next.load.mock.calls.map(([p]) => p.page)).toEqual([1]);
    expect(done).toMatchObject({ status: "accepted", accepted: { revision: 2, rows: 2 } });
    await expect(feed.readPage(page)).rejects.toThrow(/accepted/i);
    expect(await h.open().resume({ ...key, revision: 2 })).toEqual(done);
  });

  it("bounds explicit backfills by cadence, distinguishes delivery gaps from confirmed no activity", async () => {
    const h = feedHarness();
    h.at("2026-02-28T12:00:00Z");
    const feed = h.open();
    await feed.register({ ...registration, cadence: "weekly" });
    const first = feedFixtures();
    const expectedPeriods = [key.period, "2026-01-08", "2026-01-15"];
    let next = 0;
    const lookup = vi.fn(async (request: SourceRequest) => {
      expect(request).toEqual({
        scope: `account/${actor}`,
        feed_id: registration.feed_id,
        source_id: registration.source_id,
        period: expectedPeriods[next++],
      });
      const { period } = request;
      if (period === key.period) return first.event;
      if (period === "2026-01-15") return emptyFeedEvent(1, period);
      return null;
    });
    const slice = { ...range, through: "2026-01-15" };
    const coverage = await feed.backfill(slice, lookup, first.load);
    expect(coverage).toMatchObject([
      { period: key.period, status: "accepted", latest: { via: "backfill" } },
      { period: "2026-01-08", status: "missing", accepted: null },
      { period: "2026-01-15", status: "no_activity", latest: { confirmation: "notice-101" } },
    ]);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(await h.open().coverage(slice)).toEqual(coverage);
    await expect(
      feed.backfill({ ...range, through: "2026-02-19" }, lookup, first.load),
    ).rejects.toThrow();
    await expect(
      feed.backfill({ ...range, through: "2026-01-09" }, lookup, first.load),
    ).rejects.toThrow();
    await expect(
      feed.backfill({ ...range, from: "2025-12-25" }, lookup, first.load),
    ).rejects.toThrow();
    await expect(
      feed.backfill({ ...range, from: "2026-01-08" }, lookup, first.load),
    ).rejects.toThrow();
    await expect(feed.backfill({ feed_id: key.feed_id }, lookup, first.load)).rejects.toThrow();
    expect(lookup).toHaveBeenCalledTimes(3);
    await expect(
      feed.backfill(range, async () => emptyFeedEvent(1, "2026-01-08"), first.load),
    ).rejects.toThrow();
    expect(await feed.onDelivery(emptyFeedEvent(2), first.load)).toMatchObject({
      status: "held",
      reason: "NO_ACTIVITY_CONFLICT",
      accepted: { revision: 1 },
    });
  });

  it("keeps current membership and source binding in force across operations and page reads", async () => {
    const h = feedHarness();
    const feed = h.open(actor, org);
    await feed.register(registration);
    const { event, load, chunks } = feedFixtures();
    await expect(h.open(other, org).coverage(range)).rejects.toThrow(/denied/i);
    await expect(h.open().coverage(range)).rejects.toThrow(/not found/i);
    await expect(h.open(other).onDelivery(event, load)).rejects.toThrow(/not found/i);
    await expect(feed.onDelivery({ ...event, source_id: "elsewhere" }, load)).rejects.toThrow();
    await expect(feed.onDelivery({ ...event, account_id: other }, load)).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();
    await expect(
      feed.onDelivery(event, async ({ page }) => {
        h.allow(false);
        return chunks[page];
      }),
    ).rejects.toThrow(/denied/i);
    await expect(feed.readPage({ ...key, revision: 1, page: 0, stage: "bronze" })).rejects.toThrow(
      /denied/i,
    );
    h.allow(true);
    expect(await feed.coverage(range)).toMatchObject([{ status: "held", accepted: null }]);
    expect(await feed.resume({ ...key, revision: 1 }, load)).toMatchObject({ status: "accepted" });
    expect(load).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: `organization/${org}`,
        source_id: event.source_id,
        page: 0,
        source_version: "snapshot-1",
      }),
    );
    await expect(
      h.open(other).readPage({ ...key, revision: 1, page: 0, stage: "gold" }),
    ).rejects.toThrow();
    expect([...h.objects.keys()].every(path => path.startsWith(`organization/${org}/feeds/`))).toBe(
      true,
    );
  });

  it("keeps earlier backfill progress when lookup fails and can receive an older period last", async () => {
    const h = feedHarness();
    const feed = h.open();
    await feed.register(registration);
    const earlier = feedFixtures();
    const later = feedFixtures(1, "2026-01-03");
    await feed.onDelivery(later.event, later.load);
    const slice = { ...range, through: later.event.period };
    const lookup = async ({ period }: { period: string }) => {
      if (period === key.period) return earlier.event;
      throw new Error("private provider response");
    };
    await expect(feed.backfill(slice, lookup, earlier.load)).rejects.toThrow(
      "Feed lookup failed for 2026-01-02. Retry this range.",
    );
    expect(await h.open().coverage(slice)).toMatchObject([
      { status: "accepted", latest: { via: "backfill" } },
      { status: "missing", latest: null },
      { status: "accepted", latest: { via: "event" } },
    ]);
    const retry = await h
      .open()
      .backfill(
        slice,
        async ({ period }) =>
          period === key.period
            ? earlier.event
            : period === later.event.period
              ? later.event
              : emptyFeedEvent(1, period),
        earlier.load,
      );
    expect(retry.map(p => p.status)).toEqual(["accepted", "no_activity", "accepted"]);
    expect(earlier.load).toHaveBeenCalledTimes(2);
  });
});
