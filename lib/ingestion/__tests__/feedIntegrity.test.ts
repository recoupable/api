import { describe, expect, it, vi } from "vitest";
import { registration, feedFixtures, key, range } from "./feedFixtures";
import { feedHarness } from "./feedHarness";
import { emptyFeedEvent } from "./emptyFeedEvent";

describe("feed processing and evidence boundaries", () => {
  it("checks exact totals and normalized keys across pages, retaining original and silver on a hold", async () => {
    const h = feedHarness();
    const feed = h.open();
    await feed.register({
      ...registration,
      contract: { ...registration.contract, controls: [{ field: "rain", expected: "0.3" }] },
    });
    const good = feedFixtures();
    expect(await feed.onDelivery(good.event, good.load)).toMatchObject({
      status: "accepted",
      accepted: { controls: [{ field: "rain", actual: "0.3", passed: true }] },
    });
    const duplicate = feedFixtures(2, key.period, [
      '{"station":"A","mm":0.1}\n',
      '{"station":"A","mm":0.2}\n',
    ]);
    const held = await feed.onDelivery(duplicate.event, duplicate.load);
    expect(held).toMatchObject({
      status: "held",
      reason: "DUPLICATE_KEY",
      latest: { issue: { page: 1, row: 1 } },
      accepted: { revision: 1 },
      recovery: expect.stringMatching(/new revision/i),
    });
    const page = { ...key, revision: 2, page: 1 };
    expect(Buffer.from(await feed.readPage({ ...page, stage: "bronze" }))).toEqual(
      duplicate.chunks[1],
    );
    const silver = JSON.parse(
      Buffer.from(await feed.readPage({ ...page, stage: "silver" })).toString(),
    );
    expect(silver.records[0]).toMatchObject({ source_row: 1, values: { site: "A" } });
    const wrong = feedFixtures(3, key.period, ['{"station":"B","mm":9}\n']);
    expect(await feed.onDelivery(wrong.event, wrong.load)).toMatchObject({
      status: "held",
      reason: "CONTROL_FAILED",
      latest: { controls: [{ actual: "9", passed: false }] },
      accepted: { revision: 1 },
    });
    const malformed = feedFixtures(4, key.period, [
      '{"station":"C","mm":"oops"}\n',
      '{"station":"D","mm":1}\n',
    ]);
    expect(await feed.onDelivery(malformed.event, malformed.load)).toMatchObject({
      status: "held",
      reason: "VALUE_INVALID_OR_MISSING",
      latest: { pages_completed: 2, resumable: false, issue: { page: 0, row: 1, field: "rain" } },
    });
    expect(await feed.readPage({ ...page, revision: 4, stage: "bronze" })).toEqual(
      malformed.chunks[1],
    );
    expect(await h.open().resume({ ...key, revision: 4 })).toMatchObject({
      status: "held",
      reason: "VALUE_INVALID_OR_MISSING",
      accepted: { revision: 1 },
    });
  });

  it("fails closed on undeclared behavior, bad dates, oversized input and unconfirmed emptiness", async () => {
    const feed = feedHarness().open();
    const { event, load } = feedFixtures();
    await expect(feed.register({ ...registration, feed_id: "../other" })).rejects.toThrow();
    await expect(feed.register({ ...registration, delivery: "cron" })).rejects.toThrow();
    await expect(feed.register({ ...registration, format: "csv" })).rejects.toThrow();
    await expect(feed.register({ ...registration, lookback_periods: 32 })).rejects.toThrow();
    await expect(
      feed.register({
        ...registration,
        contract: {
          ...registration.contract,
          aggregate: { group_by: ["site"], sums: ["rain"] },
        },
      }),
    ).rejects.toThrow();
    await feed.register(registration);
    for (const change of [
      { period: "2026-01-06" },
      { period: "2026-02-30" },
      { period: "2025-12-31" },
      { pages: [] },
      { pages: Array(65).fill(event.pages[0]) },
      { pages: [{ ...event.pages[0], bytes: 262145 }] },
      { expected_rows: 0 },
      { expected_rows: 65537 },
      { revision: 0 },
      { source_sha256: "bad" },
    ])
      await expect(feed.onDelivery({ ...event, ...change }, load)).rejects.toThrow();
    await expect(
      feed.onDelivery({ ...emptyFeedEvent(1), confirmation: "" }, load),
    ).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();
    expect(await feed.coverage(range)).toMatchObject([{ status: "missing" }]);
  });

  it("rejects split records, incomplete row counts and a wrong whole-source digest", async () => {
    const feed = feedHarness().open();
    await feed.register(registration);
    const split = feedFixtures(1, key.period, [
      '{"station":"A","mm":1}',
      '{"station":"B","mm":2}\n',
    ]);
    expect(await feed.onDelivery(split.event, split.load)).toMatchObject({
      reason: "PAGE_BOUNDARY_INVALID",
      accepted: null,
      latest: { pages_completed: 2, resumable: false, actual_sha256: split.event.source_sha256 },
    });
    expect(await feed.readPage({ ...key, revision: 1, stage: "bronze", page: 1 })).toEqual(
      split.chunks[1],
    );
    const under = feedFixtures(2);
    expect(await feed.onDelivery({ ...under.event, expected_rows: 5 }, under.load)).toMatchObject({
      status: "held",
      reason: "ROW_COUNT_MISMATCH",
      accepted: null,
    });
    const mismatch = feedFixtures(3);
    expect(
      await feed.onDelivery({ ...mismatch.event, source_sha256: "a".repeat(64) }, mismatch.load),
    ).toMatchObject({
      status: "held",
      reason: "SOURCE_DIGEST_MISMATCH",
      accepted: null,
      latest: { actual_sha256: mismatch.event.source_sha256 },
    });
  });

  it("does not pin incorrect bytes and refuses altered originals, checkpoints and accepted output", async () => {
    const h = feedHarness();
    const feed = h.open();
    await feed.register(registration);
    const { event, load } = feedFixtures();
    const damaged = await feed.onDelivery(event, async () => Buffer.from("bad page"));
    expect(damaged).toMatchObject({
      reason: "PAGE_MISMATCH",
      accepted: null,
      latest: { next_page: 0, pages_completed: 0 },
    });
    expect(await h.open().resume({ ...key, revision: 1 }, load)).toMatchObject({
      status: "accepted",
    });
    const evidence = await h.open().receipt({ ...key, revision: 1 });
    expect(evidence).toMatchObject({
      event,
      via: "event",
      observed_at: "2026-01-05T12:00:00.000Z",
      checkpoints: [
        expect.objectContaining({
          source_sha256: event.pages[0].sha256,
          gold_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          first_failure: expect.objectContaining({ code: "PAGE_MISMATCH", actual_bytes: 8 }),
        }),
        expect.objectContaining({ source_sha256: event.pages[1].sha256, first_failure: null }),
      ],
    });
    h.allow(false);
    await expect(feed.receipt({ ...key, revision: 1 })).rejects.toThrow(/denied/i);
    h.allow(true);
    const read = { ...key, revision: 1, page: 0 };
    for (const name of ["bronze", "gold.json", "checkpoint.json"]) {
      const path = [...h.objects.keys()].find(p => p.endsWith(`/0/${name}`))!;
      expect(path).toBeDefined();
      const saved = h.objects.get(path)!;
      h.objects.set(path, Buffer.from("{}"));
      const stage = name === "bronze" ? "bronze" : "gold";
      await expect(h.open().readPage({ ...read, stage })).rejects.toThrow(/integrity/i);
      h.objects.set(path, saved);
    }
  });

  it("recovers after staging and before publication without needing the provider again", async () => {
    const h = feedHarness();
    const feed = h.open();
    await feed.register(registration);
    const { event, load } = feedFixtures();
    const original = h.store.create;
    let fail = "/1/checkpoint.json";
    h.store.create = async (path, bytes) => {
      if (path.endsWith(fail)) throw new Error("simulated process interruption");
      return original(path, bytes);
    };
    await expect(feed.onDelivery(event, load)).rejects.toThrow(/interruption/);
    expect(await h.open().coverage(range)).toMatchObject([
      {
        status: "held",
        reason: "INTERRUPTED",
        latest: { pages_completed: 1, next_page: 1 },
        accepted: null,
      },
    ]);
    fail = "/result.json";
    await expect(h.open().resume({ ...key, revision: 1 })).rejects.toThrow(/interruption/);
    expect(await feed.coverage(range)).toMatchObject([
      {
        status: "held",
        latest: { pages_completed: 2 },
        accepted: null,
      },
    ]);
    fail = "/never";
    const offline = vi.fn(async () => {
      throw new Error("no network");
    });
    expect(await h.open().resume({ ...key, revision: 1 }, offline)).toMatchObject({
      status: "accepted",
      accepted: { rows: 2, source_sha256: event.source_sha256 },
    });
    expect(offline).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("uses immutable receipts for duplicate notices and revalidates the staged source on explicit replay", async () => {
    const h = feedHarness();
    const feed = h.open();
    const config = await feed.register(registration);
    const saved = [...h.objects.entries()].find(([path]) => path.endsWith("/registration.json"))!;
    expect(JSON.parse(Buffer.from(saved[1]).toString()).value.limits).toEqual(config.limits);
    const { event, load, chunks } = feedFixtures();
    const receipt = await feed.onDelivery(event, load);
    expect(receipt.latest).toMatchObject({
      expected_bytes: chunks[0].length + chunks[1].length,
      bytes_completed: chunks[0].length + chunks[1].length,
    });
    const read = h.store.read;
    let pageReads = 0;
    h.store.read = async path => {
      if (path.endsWith("/bronze")) pageReads++;
      return read(path);
    };
    expect(await feed.onDelivery(event, load)).toEqual(receipt);
    expect(pageReads).toBe(0);
    expect(await feed.resume({ ...key, revision: 1 })).toEqual(receipt);
    expect(pageReads).toBe(2);
  });

  it("converges when a competing attempt finishes between the first two storage reads", async () => {
    const h = feedHarness();
    const feed = h.open();
    const { event, load } = feedFixtures();
    await feed.register(registration);
    const original = h.store.read;
    let nested = false;
    h.store.read = async path => {
      const bytes = await original(path);
      if (!nested && path.endsWith("/0/bronze") && !bytes) {
        nested = true;
        await h.open().onDelivery(event, load);
      }
      return bytes;
    };
    expect(await feed.onDelivery(event, load)).toMatchObject({
      status: "accepted",
      accepted: { revision: 1 },
      occurrences: [expect.objectContaining({ revision: 1 })],
    });
    expect(nested).toBe(true);
  });

  it("applies filtered controls across pages and holds a null or absent match", async () => {
    const feed = feedHarness().open();
    await feed.register({
      ...registration,
      contract: {
        ...registration.contract,
        fields: [
          registration.contract.fields[0],
          { ...registration.contract.fields[1], nullable: true },
        ],
        controls: [{ field: "rain", expected: "0.1", where: { site: "001" } }],
      },
    });
    const first = feedFixtures();
    expect(await feed.onDelivery(first.event, first.load)).toMatchObject({ status: "accepted" });
    for (const revision of [2, 3]) {
      const bad = feedFixtures(revision, key.period, [
        revision === 2 ? '{"station":"001","mm":null}\n' : '{"station":"002","mm":0.1}\n',
      ]);
      expect(await feed.onDelivery(bad.event, bad.load)).toMatchObject({
        status: "held",
        reason: "CONTROL_FAILED",
        accepted: { revision: 1 },
        latest: { controls: [{ actual: "unavailable" }] },
      });
    }
  });

  it("rechecks authority after the last checkpoint and before selecting a revision", async () => {
    const h = feedHarness();
    const feed = h.open();
    const { event, load } = feedFixtures();
    await feed.register(registration);
    const original = h.store.create;
    h.store.create = async (path, bytes) => {
      const saved = await original(path, bytes);
      if (path.endsWith("/1/checkpoint.json")) h.allow(false);
      return saved;
    };
    await expect(feed.onDelivery(event, load)).rejects.toThrow(/denied/i);
    h.allow(true);
    expect(await h.open().coverage(range)).toMatchObject([
      {
        status: "held",
        accepted: null,
        latest: { pages_completed: 2 },
      },
    ]);
    expect(await feed.resume({ ...key, revision: 1 })).toMatchObject({ status: "accepted" });
  });

  it("caps a period's history without losing earlier receipts or accepting an unrecorded revision", async () => {
    const { open } = feedHarness();
    const feed = open();
    const { limits } = await feed.register(registration);
    for (let i = 1; i <= limits.versions_per_period; i++) await feed.onDelivery(emptyFeedEvent(i));
    await expect(feed.onDelivery(emptyFeedEvent(limits.versions_per_period + 1))).rejects.toThrow(
      /version limit/i,
    );
    const view = await open().onDelivery(emptyFeedEvent(1));
    expect(view.occurrences).toHaveLength(limits.versions_per_period);
    expect(view.latest?.revision).toBe(limits.versions_per_period);
    expect(view.status).toBe("no_activity");
  });
});
