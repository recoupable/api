import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import generateAccessToken from "../generateAccessToken";
import { getAlbumReleaseDates } from "../getAlbumReleaseDates";
import getAlbums from "../getAlbums";
import { releaseDateMemory } from "../releaseDateMemory";

vi.mock("../generateAccessToken", () => ({ default: vi.fn() }));
vi.mock("../getAlbums", () => ({ default: vi.fn() }));

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

const ids = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => `album-${index + from}`);
const read = (albumIds: string[], overrides = {}) =>
  getAlbumReleaseDates({ albumIds, concurrency: 8, ...overrides });
const requestedIds = () => vi.mocked(getAlbums).mock.calls.flatMap(([params]) => params.ids);

describe("getAlbumReleaseDates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    releaseDateMemory.clear();
    vi.mocked(generateAccessToken).mockResolvedValue({ access_token: "t" } as never);
    vi.mocked(getAlbums).mockImplementation(async ({ ids: batch }) => ({
      albums: batch.map(id => ({ id, release_date: "2020-01-01" })),
      error: null,
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks Spotify once per album, then answers from memory without a token", async () => {
    await read([...ids(45), "album-0"]);
    expect(vi.mocked(getAlbums).mock.calls.map(([params]) => params.ids.length)).toEqual([
      20, 20, 5,
    ]);
    vi.clearAllMocks();

    const { dates, complete } = await read(ids(45));

    expect(dates.size).toBe(45);
    expect(complete).toBe(true);
    expect(generateAccessToken).not.toHaveBeenCalled();
    expect(getAlbums).not.toHaveBeenCalled();
  });

  it("fetches only the albums that are not remembered", async () => {
    await read(ids(30));
    vi.clearAllMocks();

    const { dates } = await read(ids(35));

    expect(requestedIds()).toEqual(ids(5, 30));
    expect(dates.size).toBe(35);
  });

  it("asks again for a date after a day", async () => {
    await read(ids(1));
    vi.clearAllMocks();
    vi.setSystemTime(Date.now() + DAY + 1);

    await read(ids(1));

    expect(requestedIds()).toEqual(ids(1));
  });

  it("does not remember a failed batch, but keeps the batches that succeeded", async () => {
    vi.mocked(getAlbums).mockImplementationOnce(async () => ({
      albums: null,
      error: new Error("429"),
    }));
    const first = await read(ids(40));
    expect(first.complete).toBe(false);
    expect(first.dates.size).toBe(20);
    vi.clearAllMocks();

    const second = await read(ids(40));

    expect(requestedIds()).toEqual(ids(20));
    expect(second.complete).toBe(true);
    expect(second.dates.size).toBe(40);
  });

  it("remembers for ten minutes that Spotify has no date for an album", async () => {
    vi.mocked(getAlbums).mockResolvedValue({
      albums: [{ id: "album-0" }],
      missingIds: ["album-1"],
      error: null,
    });
    await read(ids(2));
    vi.clearAllMocks();

    const { dates, complete } = await read(ids(2));

    expect(dates.size).toBe(0);
    expect(complete).toBe(true);
    expect(getAlbums).not.toHaveBeenCalled();

    vi.setSystemTime(Date.now() + 10 * MINUTE + 1);
    await read(ids(2));
    expect(requestedIds()).toEqual(ids(2));
  });

  it("asks again for an album Spotify left out without marking it missing", async () => {
    vi.mocked(getAlbums).mockResolvedValue({ albums: [], error: null });
    await read(ids(2));
    vi.clearAllMocks();

    await read(ids(2));

    expect(requestedIds()).toEqual(ids(2));
  });

  it("stops after a failed batch when asked to, so a rate limit is not amplified", async () => {
    vi.mocked(getAlbums).mockResolvedValue({ albums: null, error: new Error("429") });

    const { complete } = await read(ids(100), { concurrency: 1, stopOnFailure: true });

    expect(getAlbums).toHaveBeenCalledTimes(1);
    expect(complete).toBe(false);
  });

  it("returns remembered dates when no Spotify token can be generated", async () => {
    await read(ids(1));
    vi.mocked(generateAccessToken).mockResolvedValue({ access_token: null } as never);

    const { dates, complete } = await read(ids(2));

    expect([...dates.keys()]).toEqual(ids(1));
    expect(complete).toBe(false);
  });
});
