import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPreferredArtistAccountIds } from "../getPreferredArtistAccountIds";
import supabase from "../../serverClient";
import { insertAccount } from "@/lib/supabase/accounts/insertAccount";

vi.mock("../../serverClient", () => ({ default: { from: vi.fn() } }));
vi.mock("@/lib/supabase/accounts/insertAccount", () => ({ insertAccount: vi.fn() }));

type Link = { artist_id: string; updated_at: string | null };
type Row = { id: string; name: string; account_artist_ids: Link[] };

let rows: Row[];
let failingLookups: Set<string>;
let failingInserts: Set<string>;
let latency: (name: string) => number;
let active: number;
let peak: number;

const row = (id: string, name: string, links: Link[] = []): Row => ({
  id,
  name,
  account_artist_ids: links,
});

/** Case-insensitive LIKE as PostgREST and Postgres apply it (* is an alias of %). */
const ilike = (value: string, pattern: string) => {
  const source = pattern.replace(/\\(.)|[%*]|_|[.+?^${}()|[\]]/gs, (match, escaped) => {
    if (escaped) return escaped.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (match === "%" || match === "*") return ".*";
    return match === "_" ? "." : `\\${match}`;
  });
  return new RegExp(`^${source}$`, "is").test(value);
};

/** Runs one simulated database call; `work` reads or writes when the call completes. */
const call = async <T>(name: string, work: () => T): Promise<T> => {
  peak = Math.max(peak, ++active);
  await new Promise(resolve => setTimeout(resolve, latency(name)));
  active--;
  return work();
};

describe("getPreferredArtistAccountIds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    rows = [];
    failingLookups = new Set();
    failingInserts = new Set();
    latency = () => 1;
    active = 0;
    peak = 0;

    vi.mocked(supabase.from).mockReturnValue({
      select: () => ({
        ilike: (_column: string, name: string) =>
          call(name, () =>
            failingLookups.has(name)
              ? { data: null, error: { message: "lookup failed" } }
              : { data: rows.filter(account => ilike(account.name, name)), error: null },
          ),
      }),
    } as never);
    vi.mocked(insertAccount).mockImplementation(async ({ name }) =>
      call(name!, () => {
        if (failingInserts.has(name!)) throw new Error("insert failed");
        const account = row(`new:${name}`, name!);
        rows.push(account);
        return account as never;
      }),
    );
  });

  it("resolves unrelated artists concurrently within a fixed limit", async () => {
    const names = Array.from({ length: 60 }, (_, index) => `Artist ${index}`);

    const result = await getPreferredArtistAccountIds(names);

    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(20);
    expect(insertAccount).toHaveBeenCalledTimes(60);
    expect(result.size).toBe(60);
  });

  it("returns names in input order when later lookups finish first", async () => {
    latency = name => (name === "Slow" ? 20 : 1);

    const result = await getPreferredArtistAccountIds([" Slow ", "Fast", "Slow", ""]);

    expect([...result]).toEqual([
      ["slow", "new:Slow"],
      ["fast", "new:Fast"],
    ]);
  });

  it("creates one account for case variants in the same batch", async () => {
    const result = await getPreferredArtistAccountIds(["ABBA", "Other", "Abba", "abba"]);

    expect([...result]).toEqual([
      ["abba", "new:ABBA"],
      ["other", "new:Other"],
    ]);
    expect(insertAccount).toHaveBeenCalledTimes(2);
  });

  it("lets a pattern name reuse an account created earlier in the batch", async () => {
    const result = await getPreferredArtistAccountIds(["ACDC", "NSYNC", "AC\\DC", "*NSYNC"]);

    expect(result.get("ac\\dc")).toBe("new:ACDC");
    expect(result.get("*nsync")).toBe("new:NSYNC");
    expect(insertAccount).toHaveBeenCalledTimes(2);
  });

  it("does not let a pattern name match an account created later in the batch", async () => {
    latency = name => (name === "A_B" ? 20 : 1);

    const result = await getPreferredArtistAccountIds(["A_B", "AxB"]);

    expect(result.get("a_b")).toBe("new:A_B");
    expect(result.get("axb")).toBe("new:AxB");
  });

  it("prefers an exact match, then the most recently updated artist link", async () => {
    rows = [
      row("wild", "AxB", [{ artist_id: "wrong", updated_at: "2026-12-01T00:00:00Z" }]),
      row("exact-1", "A_B", [
        { artist_id: "old", updated_at: "2026-01-01T00:00:00Z" },
        { artist_id: "newest", updated_at: "2026-06-01T00:00:00Z" },
      ]),
      row("exact-2", "a_b", [{ artist_id: "middle", updated_at: "2026-03-01T00:00:00Z" }]),
      row("unlinked", "Solo"),
    ];

    const result = await getPreferredArtistAccountIds(["A_B", "Solo"]);

    expect([...result]).toEqual([
      ["a_b", "newest"],
      ["solo", "unlinked"],
    ]);
    expect(insertAccount).not.toHaveBeenCalled();
  });

  it("isolates failed lookups and inserts, and never creates after a failed lookup", async () => {
    failingLookups.add("Bad lookup");
    failingInserts.add("Bad insert");

    const result = await getPreferredArtistAccountIds(["Bad lookup", "Good", "Bad insert", "Last"]);

    expect([...result.keys()]).toEqual(["good", "last"]);
    expect(insertAccount).not.toHaveBeenCalledWith({ name: "Bad lookup" });
  });

  it("creates nothing when the same names are imported again", async () => {
    const names = ["One", "Two", "Three"];
    const first = await getPreferredArtistAccountIds(names);
    const second = await getPreferredArtistAccountIds(names);

    expect([...second]).toEqual([...first]);
    expect(insertAccount).toHaveBeenCalledTimes(3);
  });
});
