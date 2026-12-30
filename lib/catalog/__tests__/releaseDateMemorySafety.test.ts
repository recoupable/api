import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { getCatalogMeasurementsHandler } from "../getCatalogMeasurementsHandler";
import { releaseDateMemory } from "@/lib/spotify/releaseDateMemory";

const accountA = "550e8400-e29b-41d4-a716-446655440000";
const accountB = "660e8400-e29b-41d4-a716-446655440000";
const catalogA = "740d5050-40ec-4892-a040-b78bb50fef2f";
const catalogB = "840d5050-40ec-4892-a040-b78bb50fef2f";

const world = vi.hoisted(() => {
  process.env.SPOTIFY_CLIENT_ID ??= "fixture";
  process.env.SPOTIFY_CLIENT_SECRET ??= "fixture";
  return {
    caller: "",
    owners: {} as Record<string, string>,
    albums: {} as Record<string, string[]>,
    snapshotReads: 0,
  };
});

vi.mock("@/lib/auth/validateAuthContext", () => ({
  validateAuthContext: async () => ({ accountId: world.caller }),
}));
vi.mock("@/lib/catalog/getCatalogOwnerIds", () => ({
  getCatalogOwnerIds: async (accountId: string) => [accountId],
}));
vi.mock("@/lib/supabase/account_catalogs/selectAccountCatalog", () => ({
  selectAccountCatalog: async (params: { accountIds: string[]; catalogId: string }) =>
    params.accountIds.includes(world.owners[params.catalogId]) ? {} : null,
}));
vi.mock("@/lib/supabase/playcount_snapshots/selectPlaycountSnapshots", () => ({
  selectPlaycountSnapshots: async ({ catalog }: { catalog: string }) => {
    world.snapshotReads++;
    return [{ album_ids: world.albums[catalog] }];
  },
}));
vi.mock("@/lib/supabase/song_measurements/selectCatalogMeasurementsAggregate", () => ({
  selectCatalogMeasurementsAggregate: async () => ({ measuredSongCount: 1, totalStreams: 1000 }),
}));
vi.mock("@/lib/supabase/song_measurements/selectCatalogMeasurementsPage", () => ({
  selectCatalogMeasurementsPage: async () => [],
}));

/** Answers GET /v1/albums; each test decides the body from the ids asked for. */
let answer: (ids: string[]) => unknown;

const read = async (caller: string, catalogId: string) => {
  world.caller = caller;
  const response = await getCatalogMeasurementsHandler(
    new NextRequest(`http://localhost/api/catalogs/${catalogId}/measurements`),
    catalogId,
  );
  return { status: response.status, body: await response.json() };
};
const readCold = (caller: string, catalogId: string) => {
  releaseDateMemory.clear();
  return read(caller, catalogId);
};

describe("release date memory, through the measurements handler", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T00:00:00Z") });
    releaseDateMemory.clear();
    world.owners = { [catalogA]: accountA, [catalogB]: accountB };
    world.albums = { [catalogA]: ["a", "shared"], [catalogB]: ["b", "shared"] };
    world.snapshotReads = 0;
    const dates: Record<string, string> = {
      a: "2001-01-01",
      b: "2016-01-01",
      shared: "2011-01-01",
    };
    answer = ids => ({ albums: ids.map(id => ({ id, release_date: dates[id] })) });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input);
        if (url.pathname === "/api/token") return Response.json({ access_token: "app" });
        return Response.json(answer(url.searchParams.get("ids")!.split(",")));
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("gives an account without access the same 404 whether or not the memory is warm", async () => {
    const cold = await readCold(accountB, catalogA);
    await read(accountA, catalogA);
    world.snapshotReads = 0;
    vi.mocked(fetch).mockClear();

    const warm = await read(accountB, catalogA);

    expect(warm).toEqual(cold);
    expect(warm).toEqual({ status: 404, body: { status: "error", error: "Catalog not found" } });
    // Rejected before any release-date work, so there is nothing to time either.
    expect(world.snapshotReads).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers two accounts sharing an album as it would have answered each alone", async () => {
    const coldA = await readCold(accountA, catalogA);
    const coldB = await readCold(accountB, catalogB);
    expect([coldA.body.catalog_age_years, coldB.body.catalog_age_years]).toEqual([25, 15]);

    releaseDateMemory.clear();
    expect(await read(accountA, catalogA)).toEqual(coldA);
    expect(await read(accountB, catalogB)).toEqual(coldB);
    expect(await read(accountA, catalogA)).toEqual(coldA);
  });

  it.each<[string, (ids: string[]) => unknown]>([
    ["a short response", ids => ({ albums: ids.includes("a") ? [{ id: "a" }] : [] })],
    ["an explicit null", ids => ({ albums: ids.map(id => (id === "a" ? null : dated(id))) })],
    ["no albums field", () => ({})],
    ["a null albums field", () => ({ albums: null })],
    ["a null body", () => null],
    ["an undated album", ids => ({ albums: ids.map(id => (id === "a" ? { id } : dated(id))) })],
    ["another album's id", ids => ({ albums: ids.map(id => dated(id === "a" ? "other" : id)) })],
    [
      "albums out of order",
      ids => ({ albums: ids.length === 2 ? [dated("shared"), null] : [null] }),
    ],
  ])("matches the cold answer on a warm read after %s", async (_, malformed) => {
    answer = malformed;
    const cold = await readCold(accountA, catalogA);

    expect(await read(accountA, catalogA)).toEqual(cold);
  });

  it("does not let an album returned for another id replace what is known about it", async () => {
    world.albums = { [catalogA]: ["a"], [catalogB]: ["b"] };
    const coldB = await readCold(accountB, catalogB);
    answer = () => ({ albums: [{ id: "b" }] });
    await read(accountA, catalogA);

    expect(await read(accountB, catalogB)).toEqual(coldB);
  });

  it("keeps a date when an overlapping lookup of the same album finds none", async () => {
    world.albums = { [catalogA]: ["a"] };
    const cold = await readCold(accountA, catalogA);
    releaseDateMemory.clear();

    const answers: ((body: unknown) => void)[] = [];
    const fixture = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input).includes("/albums")
        ? Response.json(await new Promise(resolve => answers.push(resolve)))
        : fixture(input, init),
    );
    const first = read(accountA, catalogA);
    const second = read(accountA, catalogA);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[0]({ albums: [{ id: "a", release_date: "2001-01-01" }] });
    await first;
    answers[1]({ albums: [null] });
    await second;

    expect(await read(accountA, catalogA)).toEqual(cold);
  });
});

/** An album with a date old enough to change the catalog's age. */
function dated(id: string) {
  return { id, release_date: id === "other" ? "1990-01-01" : "2005-01-01" };
}
