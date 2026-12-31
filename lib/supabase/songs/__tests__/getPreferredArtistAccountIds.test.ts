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
let checkRows: number[];
let checkResult: (() => unknown) | undefined;
let sampleResult: { data: Row[] | null; error: unknown } | undefined;
let batchResult: ((matched: Row[]) => unknown) | undefined;

/** Cuts accounts and each account's links at the server's row limit, like PostgREST. */
const cut = (matched: Row[]) =>
  matched.slice(0, rowLimit).map(account => ({
    ...account,
    account_artist_ids: account.account_artist_ids.slice(0, rowLimit),
  }));

/** The check found every name; accounts changed before the batches ran. */
const allFound = (names: string[]) => () => ({ data: names.map(name => ({ name })), error: null });
const failed = () => ({ data: null, error: { message: "down" } });

describe("getPreferredArtistAccountIds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    rows = existing.map(name => row(name));
    calls = [];
    checkRows = [];
    batchResult = undefined;
    checkResult = undefined;
    sampleResult = undefined;
    rowLimit = 1000;

    vi.mocked(supabase.from).mockReturnValue({
      select: () => ({
        limit: async (rowCount: number) => {
          calls.push("sample");
          return sampleResult ?? { data: rows.slice(0, Math.min(rowCount, rowLimit)), error: null };
        },
        in: (column: string, names: string[]) => ({
          limit: async (rowCount: number) => {
            expect.soft(column).toBe("name");
            calls.push(`check of ${names.length}`);
            const matched = rows.filter(account => names.includes(account.name));
            const data = cut(matched).slice(0, rowCount);
            if (!checkResult) checkRows.push(data.length);
            return checkResult?.() ?? { data: data.map(({ name }) => ({ name })), error: null };
          },
        }),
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

    expect(calls).toEqual(["check of 50", "sample", "batch of 25", "batch of 25"]);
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
    checkResult = allFound(["Twin", "Abba", "ABBA", "Linked", ...existing]);

    const result = await getPreferredArtistAccountIds([
      ...["Twin", "Abba", "ABBA", "Linked"],
      ...existing,
    ]);

    expect(calls).toEqual([
      ...["check of 54", "sample", "batch of 25", "batch of 25", "batch of 4"],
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

    expect(calls).toEqual(["check of 50", "sample", "batch of 25", "batch of 25", "Existing 3"]);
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
  ])(
    "looks up every name alone when the %s one disappears after the check",
    async (_place, list, reads) => {
      const names = list("New");
      checkResult = allFound(names);

      const result = await getPreferredArtistAccountIds(names);

      expect(calls).toEqual([
        "check of 51",
        ...reads,
        ...names.flatMap(name => (name === "New" ? ["New", "insert New"] : [name])),
      ]);
      expect(result.size).toBe(51);
    },
  );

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
      checkResult = allFound(names);

      const result = await getPreferredArtistAccountIds(names);

      expect(calls).toContain("Existing 0");
      expect(result.get("existing 0")).toBe(limit === 1 ? "id:Existing 0" : "twin link");
    },
  );

  it("does not trust a single link when the server limit could be one row", async () => {
    rows = [row("Existing 0", ["one", "two"])];
    rowLimit = 1;
    checkResult = allFound(existing.slice(0, 25));

    await getPreferredArtistAccountIds(existing.slice(0, 25));

    expect(calls.slice(0, 3)).toEqual(["check of 25", "sample", "Existing 0"]);
  });

  it.each([
    ["fails", { data: null, error: { message: "down" } }],
    ["returns no rows", { data: [], error: null }],
    ["returns one row", { data: [row("Existing 0")], error: null }],
  ])("sends no batch when the sample %s", async (_reason, response) => {
    sampleResult = response;

    const result = await getPreferredArtistAccountIds(existing);

    expect(calls).toEqual(["check of 50", "sample", ...existing]);
    expect(result.size).toBe(50);
  });

  it("drops earlier batches when a later one fails", async () => {
    let batches = 0;
    batchResult = matched =>
      ++batches === 2 ? { data: null, error: { message: "down" } } : { data: matched, error: null };

    await getPreferredArtistAccountIds(existing);

    expect(calls).toEqual(["check of 50", "sample", "batch of 25", "batch of 25", ...existing]);
  });

  it.each([
    ["fails", () => ({ data: null, error: { message: "down" } })],
    ["may be cut off", () => ({ data: rows, error: null })],
    ["finds few accounts", () => ({ data: [], error: null })],
  ])("falls back to single lookups when a batch %s", async (_reason, response) => {
    batchResult = response;

    const result = await getPreferredArtistAccountIds(existing);

    expect(calls).toEqual(["check of 50", "sample", "batch of 25", ...existing]);
    expect(result.size).toBe(50);
    expect(insertAccount).not.toHaveBeenCalled();
  });

  describe("checking that every artist exists", () => {
    const known = (count: number) => Array.from({ length: count }, (_, index) => `Known ${index}`);

    /** Runs the import, then again with the check failing, which leaves only single lookups. */
    const expectSameChoicesAlone = async (names: string[]) => {
      const checked = await getPreferredArtistAccountIds(names);
      const checkedCalls = calls;
      calls = [];
      checkResult = failed;
      const alone = await getPreferredArtistAccountIds(names);

      expect(calls.slice(1)).toEqual(names);
      expect([...checked]).toEqual([...alone]);
      expect(insertAccount).not.toHaveBeenCalled();
      return checkedCalls;
    };

    it("checks every name before the first batch", async () => {
      const names = known(150);
      rows = names.map(name => row(name));

      await getPreferredArtistAccountIds(names);

      const batches = Array(6).fill("batch of 25");
      expect(calls).toEqual(["check of 100", "check of 50", "sample", ...batches]);
    });

    it.each([
      [0, ["check of 100"]],
      [99, ["check of 100"]],
      [100, ["check of 100", "check of 50"]],
      [149, ["check of 100", "check of 50"]],
    ])("sends no batch when name %i is missing", async (missing, checks) => {
      const names = known(150);
      rows = names.filter((_, index) => index !== missing).map(name => row(name));

      await getPreferredArtistAccountIds(names);

      const lookups = names.flatMap((name, index) =>
        index === missing ? [name, `insert ${name}`] : [name],
      );
      expect(calls).toEqual([...checks, ...lookups]);
    });

    it.each([
      ["leaves it out", undefined],
      ["ignores case", allFound(existing.with(7, "EXISTING 7"))],
    ])("sends no batch for a name stored in another case if the server %s", async (_how, check) => {
      rows[7] = row("EXISTING 7");
      checkResult = check;

      const result = await getPreferredArtistAccountIds(existing);

      expect(calls).toEqual(["check of 50", ...existing]);
      expect(result.get("existing 7")).toBe("id:EXISTING 7");
    });

    it.each([
      ["fails", failed],
      ["fails but returns rows", () => ({ ...allFound(existing)(), error: { message: "down" } })],
      [
        "throws",
        () => {
          throw new TypeError("fetch failed");
        },
      ],
    ])("sends no batch when the check %s", async (_reason, response) => {
      checkResult = response;

      const result = await getPreferredArtistAccountIds(existing);

      expect(calls).toEqual(["check of 50", ...existing]);
      expect(result.size).toBe(50);
    });

    it.each(['Say "Hi"', "A\\B", "A_B", "x\u0001y", "x".repeat(4000)])(
      "sends no check when a name is unsafe or too long: %j",
      async name => {
        rows.push(row(name));

        await getPreferredArtistAccountIds([...existing, name]);

        expect(calls).toEqual([...existing, name]);
      },
    );

    it("keeps each check short enough for a URL", async () => {
      const names = known(60).map(name => name + "\u65e5".repeat(30));
      rows = names.map(name => row(name));

      await getPreferredArtistAccountIds(names);

      const encoded = new URLSearchParams({ "": `"${names[59]}",` }).toString().length;
      const sizes = calls.filter(call => call.startsWith("check")).map(call => +call.slice(9));
      expect(sizes.reduce((sum, size) => sum + size)).toBe(60);
      expect(Math.max(...sizes) * encoded).toBeLessThan(4100);
      expect(calls).toContain("batch of 25");
    });

    it("still batches the most rows usable batches can return in one check", async () => {
      // Ten long names fill the first check, so the second starts partway through a batch.
      const names = [...known(10).map(name => name + "x".repeat(382)), ...known(100)];
      rows = names.map(name => row(name));
      for (let start = 0; start < names.length; start += 25) {
        const twin = names[start || 10];
        const spare = 99 - names.slice(start, start + 25).length;
        for (let copy = 0; copy < spare; copy++)
          rows.push({ ...row(twin, [`${twin} link ${copy}`]), id: `${twin} ${copy}` });
      }

      const checkedCalls = await expectSameChoicesAlone(names);

      expect(checkRows).toEqual([10, 485]);
      expect(checkedCalls).toEqual([
        ...["check of 10", "check of 100", "sample"],
        ...[...Array(4).fill("batch of 25"), "batch of 10"],
        ...[names[10], names[25], names[50], names[75], names[100]],
      ]);
    });

    it.each([
      ["our own row limit", Infinity, 500],
      ["the server's row limit", 40, 40],
    ])("sends no batch when %s hides a name", async (_whose, limit, rowsRead) => {
      const copies = Array.from({ length: 500 }, (_, copy) => ({
        ...row("Existing 0", [`link ${copy}`]),
        id: `copy ${copy}`,
      }));
      rows.unshift(...copies);
      rowLimit = limit;

      const checkedCalls = await expectSameChoicesAlone(existing);

      expect(checkedCalls).toEqual(["check of 50", ...existing]);
      expect(checkRows).toEqual([rowsRead]);
    });

    it("never chooses the account itself", async () => {
      const other = row("EXISTING 3");
      other.account_artist_ids = [{ artist_id: "newer", updated_at: "2026-03-01" }];
      rows.push(other);

      const result = await getPreferredArtistAccountIds(existing);

      expect(calls).toEqual(["check of 50", "sample", "batch of 25", "batch of 25", "Existing 3"]);
      expect(result.get("existing 3")).toBe("newer");
    });
  });
});
