import { describe, expect, it, vi } from "vitest";
import { INGESTION_MAX_ARTIFACT_BYTES } from "../const";
import { actor, org, feedFixtures, key, registration, range } from "./feedFixtures";
import { feedHarness } from "./feedHarness";

describe("feed readback at authority and selection boundaries", () => {
  it("refuses a gold page when a newer revision commits while its bytes are loading", async () => {
    const h = feedHarness();
    const feed = h.open();
    await feed.register(registration);
    const first = feedFixtures();
    const second = feedFixtures(2, key.period, ['{"station":"new","mm":4}\n']);
    await feed.onDelivery(first.event, first.load);
    const read = h.store.read;
    let replaced = false;
    h.store.read = async path => {
      const bytes = await read(path);
      if (!replaced && path.endsWith("/gold.json")) {
        replaced = true;
        await h.open().onDelivery(second.event, second.load);
      }
      return bytes;
    };
    const page = { ...key, stage: "gold", page: 0 };
    await expect(feed.readPage({ ...page, revision: 1 })).rejects.toThrow(/not accepted/i);
    expect(replaced).toBe(true);
    expect(await feed.coverage(range)).toMatchObject([{ accepted: { revision: 2 } }]);
    const selected = await feed.readPage({ ...page, revision: 2 });
    expect(JSON.parse(Buffer.from(selected).toString()).records).toEqual([
      { site: "new", rain: "4" },
    ]);
  });

  it("uses canonical UUIDs for current authorization and storage in both namespaces", async () => {
    const h = feedHarness();
    const upper = actor.toUpperCase();
    expect(await h.authorize(upper, org.toUpperCase())).toBe(`organization/${org}`);
    h.authorize.mockClear();
    for (const organization of [undefined, org]) {
      const scope = organization ? `organization/${org}` : `account/${actor}`;
      const feed = h.open(upper, organization?.toUpperCase());
      expect(await feed.register(registration)).toMatchObject({ scope });
      expect(await h.open(actor, organization).describe(registration.feed_id)).toMatchObject({
        scope,
      });
      const lookup = vi.fn(async () => null);
      await feed.backfill(range, lookup);
      expect(lookup).toHaveBeenCalledExactlyOnceWith({
        ...key,
        scope,
        source_id: registration.source_id,
      });
      expect(h.authorize).toHaveBeenCalled();
      for (const args of h.authorize.mock.calls) expect(args).toEqual([actor, organization]);
      h.authorize.mockClear();
    }
  });

  it("refuses oversized stored metadata before decoding even a correctly bound JSON document", async () => {
    const h = feedHarness();
    const feed = h.open();
    await feed.register(registration);
    const [encoded] = h.objects.values();
    const bytes = Buffer.alloc(INGESTION_MAX_ARTIFACT_BYTES + 1, 0x20);
    bytes.set(encoded);
    h.store.read = async () => bytes;
    const decode = vi.spyOn(TextDecoder.prototype, "decode");
    try {
      await expect(feed.describe(registration.feed_id)).rejects.toThrow(/size limit/i);
      expect(decode).not.toHaveBeenCalled();
    } finally {
      decode.mockRestore();
    }
  });
});
