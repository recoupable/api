import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPreferredArtistAccountIds } from "../getPreferredArtistAccountIds";
import supabase from "../../serverClient";
import { insertAccount } from "@/lib/supabase/accounts/insertAccount";

vi.mock("../../serverClient", () => ({ default: { from: vi.fn() } }));
vi.mock("@/lib/supabase/accounts/insertAccount", () => ({ insertAccount: vi.fn() }));

type Link = { artist_id: string; updated_at: string | null };
type Row = { id: string; name: string; account_artist_ids: Link[] };

const row = (name: string, links: string[] = []): Row => ({
  id: `id:${name}`,
  name,
  account_artist_ids: links.map(artist_id => ({ artist_id, updated_at: null })),
});
const matches = (account: Row, name: string) =>
  account.name.toLowerCase() === name.toLowerCase() || (name === "A%" && /^a/i.test(account.name));

const existing = Array.from({ length: 50 }, (_, index) => `Existing ${index}`);
let rows: Row[];
let calls: string[];
let rowLimit: number;
let sampleResult: { data: Row[] | null; error: unknown } | undefined;
let batchResult: ((matched: Row[]) => unknown) | undefined;

/** Cuts accounts and each account's links at the server's row limit, like PostgREST. */
const cut = (matched: Row[]) =>
  matched.slice(0, rowLimit).map(account => ({
    ...account,
    account_artist_ids: account.account_artist_ids.slice(0, rowLimit),
  }));

describe("getPreferredArtistAccountIds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    rows = existing.map(name => row(name));
    calls = [];
    batchResult = undefined;
    sampleResult = undefined;
    rowLimit = 1000;

    vi.mocked(supabase.from).mockReturnValue({
      select: () => ({
        limit: async (rowCount: number) => {
          calls.push("sample");
          return sampleResult ?? { data: rows.slice(0, Math.min(rowCount, rowLimit)), error: null };
        },
        ilike: async (_column: string, name: string) => {
          calls.push(name);
          return { data: cut(rows.filter(account => matches(account, name))), error: null };
        },
        or: async (filter: string) => {
          const names = [...filter.matchAll(/name\.ilike\."([^"]*)"/g)].map(match => match[1]);
          calls.push(`batch of ${names.length}`);
          const matched = rows.filter(account => names.some(name => matches(account, name)));
          return batchResult?.(matched) ?? { data: cut(matched), error: null };
        },
      }),
    } as never);
    vi.mocked(insertAccount).mockImplementation(async ({ name }) => {
      calls.push(`insert ${name}`);
      rows.push(row(name!));
      return rows.at(-1) as never;
    });
  });

  it("resolves existing artists in batches instead of one query each", async () => {
    rows[3] = row("Existing 3", ["linked"]);

    const result = await getPreferredArtistAccountIds(existing);

    expect(calls).toEqual(["sample", "batch of 25", "batch of 25"]);
    expect([...result.keys()]).toEqual(existing.map(name => name.toLowerCase()));
    expect(result.get("existing 0")).toBe("id:Existing 0");
    expect(result.get("existing 3")).toBe("linked");
  });

  it("leaves small imports exactly as they were", async () => {
    await getPreferredArtistAccountIds(["Existing 1", "New"]);

    expect(calls).toEqual(["Existing 1", "New", "insert New"]);
  });

  it("looks up only the ambiguous names alone when every artist exists", async () => {
    rows.push(row("Twin"), row("TWIN"), row("Linked", ["one", "two"]), row("Abba"));

    const result = await getPreferredArtistAccountIds([
      ...["Twin", "Abba", "ABBA", "Linked"],
      ...existing,
    ]);

    expect(calls).toEqual([
      ...["sample", "batch of 25", "batch of 25", "batch of 4"],
      ...["Twin", "Abba", "ABBA", "Linked"],
    ]);
    expect(result.get("abba")).toBe("id:Abba");
    expect(result.size).toBe(53);
  });

  it("picks the newest of several links, in a lookup of its own after the batch", async () => {
    rows[3].account_artist_ids = [
      { artist_id: "oldest", updated_at: "2026-01-01" },
      { artist_id: "newest", updated_at: "2026-03-01" },
      { artist_id: "middle", updated_at: "2026-02-01" },
    ];

    const result = await getPreferredArtistAccountIds(existing);

    expect(calls).toEqual(["sample", "batch of 25", "batch of 25", "Existing 3"]);
    expect(result.get("existing 3")).toBe("newest");
  });

  // Skipping lookups only for some names would bring overlapping imports to the same new
  // artist closer together, and both could then create it.
  it.each([
    ["first", (name: string) => [name, ...existing], ["sample", "batch of 25"]],
    [
      "last",
      (name: string) => [...existing, name],
      ["sample", "batch of 25", "batch of 25", "batch of 1"],
    ],
  ])("looks up every name alone when the %s one is missing", async (_place, list, reads) => {
    const names = list("New");

    const result = await getPreferredArtistAccountIds(names);

    expect(calls).toEqual([
      ...reads,
      ...names.flatMap(name => (name === "New" ? ["New", "insert New"] : [name])),
    ]);
    expect(result.size).toBe(51);
  });

  it("sends no batch when a name cannot be quoted safely", async () => {
    await getPreferredArtistAccountIds([...existing, 'Say "Hi"']);

    expect(calls).toEqual([...existing, 'Say "Hi"', 'insert Say "Hi"']);
  });

  it("uses only single lookups when any name contains a pattern character", async () => {
    const names = [...existing, "Abba", "A%"];

    const result = await getPreferredArtistAccountIds(names);

    expect(calls).toEqual([...existing, "Abba", "insert Abba", "A%"]);
    expect(result.get("a%")).toBe("id:Abba");
  });

  it("prefers an exact name over a pattern match with a newer link", async () => {
    const newer = row("Abba");
    newer.account_artist_ids = [{ artist_id: "newer pattern match", updated_at: "2026-03-01" }];
    const exact = row("A%");
    exact.account_artist_ids = [{ artist_id: "older exact match", updated_at: "2026-01-01" }];
    rows.push(newer, exact);

    const result = await getPreferredArtistAccountIds(["A%"]);

    expect(calls).toEqual(["A%"]);
    expect(result.get("a%")).toBe("older exact match");
  });

  it.each([1, 2, 10, 24, 25, 26, 100])(
    "finds a duplicate account just past a server limit of %i rows",
    async limit => {
      const names = existing.slice(0, 25);
      const padding = Array.from({ length: 100 }, () => row("Existing 24"));
      const twin = { ...row("Existing 0", ["twin link"]), id: "twin" };
      twin.account_artist_ids = [{ artist_id: "twin link", updated_at: "2026-01-01" }];
      rows = [...names.map(name => row(name)), ...padding];
      rows.splice(limit, 0, twin);
      rowLimit = limit;

      const result = await getPreferredArtistAccountIds(names);

      expect(calls).toContain("Existing 0");
      expect(result.get("existing 0")).toBe(limit === 1 ? "id:Existing 0" : "twin link");
    },
  );

  it("does not trust a single link when the server limit could be one row", async () => {
    rows = [row("Existing 0", ["one", "two"])];
    rowLimit = 1;

    await getPreferredArtistAccountIds(existing.slice(0, 25));

    expect(calls.slice(0, 2)).toEqual(["sample", "Existing 0"]);
  });

  it.each([
    ["fails", { data: null, error: { message: "down" } }],
    ["returns no rows", { data: [], error: null }],
    ["returns one row", { data: [row("Existing 0")], error: null }],
  ])("sends no batch when the sample %s", async (_reason, response) => {
    sampleResult = response;

    const result = await getPreferredArtistAccountIds(existing);

    expect(calls).toEqual(["sample", ...existing]);
    expect(result.size).toBe(50);
  });

  it("drops earlier batches when a later one fails", async () => {
    let batches = 0;
    batchResult = matched =>
      ++batches === 2 ? { data: null, error: { message: "down" } } : { data: matched, error: null };

    await getPreferredArtistAccountIds(existing);

    expect(calls).toEqual(["sample", "batch of 25", "batch of 25", ...existing]);
  });

  it.each([
    ["fails", () => ({ data: null, error: { message: "down" } })],
    ["may be cut off", () => ({ data: rows, error: null })],
    ["finds few accounts", () => ({ data: [], error: null })],
  ])("falls back to single lookups when a batch %s", async (_reason, response) => {
    batchResult = response;

    const result = await getPreferredArtistAccountIds(existing);

    expect(calls).toEqual(["sample", "batch of 25", ...existing]);
    expect(result.size).toBe(50);
    expect(insertAccount).not.toHaveBeenCalled();
  });
});
