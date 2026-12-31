import { beforeEach, expect, it, vi } from "vitest";
import { selectSites } from "../selectSites";
import { selectSiteSummaries } from "../selectSiteSummaries";
const m = vi.hoisted(() => {
  const q: Record<string, unknown> & { result: unknown } = { result: undefined };
  for (const key of ["select", "eq", "order", "limit"]) q[key] = vi.fn(() => q);
  q.then = (resolve: (value: unknown) => void) => resolve(q.result);
  return q;
});
vi.mock("../siteTable", () => ({ siteTable: () => m }));
const row = {
  id: "site",
  name: "Album",
  assets: [],
  published_at: null,
  updated_at: "2026-12-01T00:00:00+00:00",
  background: null,
  foreground: null,
  headline: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  m.result = { data: [row], error: null };
});
it("never asks the database for page code", async () => {
  await selectSiteSummaries("owner");
  const columns = String(vi.mocked(m.select as () => void).mock.calls.flat()[0]).split(",");
  expect(columns).toEqual([
    "id",
    "name",
    "assets",
    "published_at",
    "updated_at",
    "background:draft->design->background",
    "foreground:draft->design->foreground",
    "headline:draft->design->headline",
  ]);
});
it.each([selectSites, selectSiteSummaries])(
  "%o keeps the workspace scope, order, limit and artist filter",
  async select => {
    await select("owner");
    expect(m.eq).toHaveBeenCalledExactlyOnceWith("owner_id", "owner");
    expect(m.order).toHaveBeenCalledWith("updated_at", { ascending: false });
    expect(m.limit).toHaveBeenCalledWith(100);
    await select("owner", "artist");
    expect(m.eq).toHaveBeenLastCalledWith("artist_id", "artist");
  },
);
it("still reads whole rows for the full list", async () => {
  expect(await selectSites("owner")).toEqual([row]);
  expect(m.select).toHaveBeenCalledExactlyOnceWith("*");
});
it("returns the card fields with the first image only", async () => {
  m.result = {
    data: [
      {
        ...row,
        assets: [
          { url: "https://a.test/song.mp3", name: "song", type: "audio" },
          { url: "https://a.test/1.webp", name: "cover", type: "image", generation: {} },
          { url: "https://a.test/2.webp", name: "back", type: "image" },
        ],
        published_at: "2026-12-02T00:00:00+00:00",
        background: "#112233",
        foreground: "#eeeeee",
        headline: "Hello",
      },
    ],
    error: null,
  };
  expect(await selectSiteSummaries("owner")).toEqual([
    {
      id: "site",
      name: "Album",
      assets: [{ url: "https://a.test/1.webp", type: "image" }],
      draft: { design: { background: "#112233", foreground: "#eeeeee", headline: "Hello" } },
      published: true,
      updated_at: row.updated_at,
    },
  ]);
});
it("reports a site without artwork, a draft or a publication", async () => {
  expect(await selectSiteSummaries("owner")).toEqual([
    {
      id: "site",
      name: "Album",
      assets: [],
      draft: null,
      published: false,
      updated_at: row.updated_at,
    },
  ]);
});
it("fails like the full list when the read fails", async () => {
  m.result = { data: null, error: { message: "down" } };
  await expect(selectSiteSummaries("owner")).rejects.toThrow("Could not load sites");
});
