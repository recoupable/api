import { describe, it, expect, vi, beforeEach } from "vitest";
import { selectChatsWithSessions } from "@/lib/supabase/chats/selectChatsWithSessions";

type Call = { method: string; args: unknown[] };
const queries: Call[][] = [];
const responses: { data: unknown; count?: number | null; error?: unknown }[] = [];

vi.mock("@/lib/supabase/serverClient", () => {
  // Every builder method records itself; awaiting the builder yields the next queued response.
  const createBuilder = (calls: Call[]) => {
    const builder: unknown = new Proxy(
      {},
      {
        get: (_target, method: string) =>
          method === "then"
            ? (resolve: (value: unknown) => void) => resolve(responses.shift())
            : (...args: unknown[]) => {
                calls.push({ method, args });
                return builder;
              },
      },
    );
    return builder;
  };
  return {
    default: {
      from: (table: string) => {
        const calls: Call[] = [{ method: "from", args: [table] }];
        queries.push(calls);
        return createBuilder(calls);
      },
    },
  };
});

const argsOf = (query: Call[], method: string) =>
  query.filter(call => call.method === method).map(call => call.args);
const tables = () => queries.map(query => query[0].args[0]);

const session = (id: string, chats: { id: string; updated_at: string }[]) => ({
  id,
  account_id: "acc-1",
  artist_id: null,
  status: "running",
  all_chats: chats.map(chat => ({ ...chat, session_id: id, title: "T", messages: [{ id: "m" }] })),
  last_chat: chats.slice(-1).map(({ id }) => ({ id })),
});
const at = "2026-01-01T00:00:00+00:00";

beforeEach(() => {
  queries.length = 0;
  responses.length = 0;
});

describe("selectChatsWithSessions with accountIds", () => {
  it("starts from the accounts' unarchived sessions", async () => {
    responses.push({ data: [], count: 0 });

    const accountIds = ["acc-1", "acc-2"];
    expect(await selectChatsWithSessions({ accountIds, artistAccountId: "artist-9" })).toEqual([]);

    expect(tables()).toEqual(["sessions"]);
    const [query] = queries;
    expect(argsOf(query, "select")[0][1]).toEqual({ count: "estimated" });
    expect(String(argsOf(query, "select")[0][0])).toContain("chats!inner");
    expect(argsOf(query, "in")).toEqual([["account_id", accountIds]]);
    expect(argsOf(query, "neq")).toEqual([["status", "archived"]]);
    expect(argsOf(query, "eq")).toEqual([["artist_id", "artist-9"]]);
    expect(argsOf(query, "limit")).toContainEqual([1, { referencedTable: "all_chats.messages" }]);
  });

  it("excludes chats with no messages", async () => {
    const sessionWithEmptyChat = session("s1", [
      { id: "c1", updated_at: at },
      { id: "empty", updated_at: at },
    ]);
    sessionWithEmptyChat.all_chats[1].messages = [];
    responses.push({ data: [sessionWithEmptyChat], count: 1 });

    const rows = await selectChatsWithSessions({ accountIds: ["acc-1"] });

    expect(rows?.map(row => row.id)).toEqual(["c1"]);
    expect(tables()).toEqual(["sessions"]);
  });

  it("flattens sessions with several chats, newest first across sessions", async () => {
    // Postgres drops trailing zeros, so fractions differ in length or are absent.
    responses.push({
      data: [
        session("s1", [
          { id: "c1", updated_at: "2026-01-01T00:00:01+00:00" },
          { id: "c4", updated_at: "2026-01-01T00:00:01.123456+00:00" },
        ]),
        session("s2", [
          { id: "c2", updated_at: "2026-01-01T00:00:01.12+00:00" },
          { id: "c3", updated_at: "2026-01-01T00:00:01.123455+00:00" },
        ]),
      ],
      count: 2,
    });

    const rows = await selectChatsWithSessions({ accountIds: ["acc-1"] });

    expect(rows?.map(row => row.id)).toEqual(["c4", "c3", "c2", "c1"]);
    expect(rows?.[0]).toEqual({
      id: "c4",
      title: "T",
      session_id: "s1",
      updated_at: "2026-01-01T00:00:01.123456+00:00",
      messages: [{ id: "m" }],
      session: { id: "s1", account_id: "acc-1", artist_id: null, status: "running" },
    });
  });

  it.each([
    [
      "1,000 sessions",
      Array.from({ length: 1000 }, (_, i) => session(`s${i}`, [{ id: `c${i}`, updated_at: at }])),
    ],
    [
      "1,000 chats",
      [
        session(
          "s1",
          Array.from({ length: 1000 }, (_, i) => ({ id: `c${i}`, updated_at: at })),
        ),
      ],
    ],
  ])("lets the database pick the newest chats at %s, where rows may be cut", async (_, data) => {
    const newest = [{ id: "newest" }];
    responses.push({ data, count: data.length }, { data: newest });

    const result = await selectChatsWithSessions({
      accountIds: ["acc-1"],
      artistAccountId: "artist-9",
    });

    expect(result).toEqual(newest);
    expect(tables()).toEqual(["sessions", "chats"]);
    const query = queries[1];
    expect(argsOf(query, "neq")).toEqual([["session.status", "archived"]]);
    expect(argsOf(query, "in")).toEqual([["session.account_id", ["acc-1"]]]);
    expect(argsOf(query, "eq")).toEqual([["session.artist_id", "artist-9"]]);
    expect(argsOf(query, "order")).toEqual([["updated_at", { ascending: false }]]);
  });

  const twoChats = [
    { id: "c1", updated_at: at },
    { id: "c2", updated_at: at },
  ];
  it.each([
    ["fewer sessions than the count", { data: [session("s1", twoChats)], count: 2 }],
    ["a missing count", { data: [session("s1", twoChats)], count: null }],
    [
      "a session whose chats stop before its last chat",
      { data: [{ ...session("s1", twoChats), last_chat: [{ id: "c3" }] }], count: 1 },
    ],
  ])("runs the chats query on %s, whatever the row cap is", async (_, response) => {
    const newest = [{ id: "newest" }];
    responses.push(response, { data: newest });

    expect(await selectChatsWithSessions({ accountIds: ["acc-1"] })).toEqual(newest);
    expect(tables()).toEqual(["sessions", "chats"]);
  });

  it("compares each session's chats and last chat in one shared order", async () => {
    responses.push({ data: [], count: 0 });

    await selectChatsWithSessions({ accountIds: ["acc-1"] });

    expect(argsOf(queries[0], "order")).toEqual([
      ["id", { referencedTable: "all_chats" }],
      ["id", { referencedTable: "last_chat", ascending: false }],
    ]);
    expect(argsOf(queries[0], "limit")).toContainEqual([1, { referencedTable: "last_chat" }]);
  });

  it("does not trust a count that matches a read cut by its own limit", async () => {
    // With no server row cap the count is a planner estimate, so it can match by chance.
    // Empty chats keep the row total under the limit.
    const data = Array.from({ length: 1000 }, (_, i) => {
      const full = session(`s${i}`, [{ id: `c${i}`, updated_at: at }]);
      return i < 500
        ? full
        : { ...full, all_chats: full.all_chats.map(chat => ({ ...chat, messages: [] })) };
    });
    const newest = [{ id: "newest" }];
    responses.push({ data, count: 1000 }, { data: newest });

    expect(await selectChatsWithSessions({ accountIds: ["acc-1"] })).toEqual(newest);
    expect(tables()).toEqual(["sessions", "chats"]);
  });

  it("runs the chats query when the sessions read fails", async () => {
    const rows = [{ id: "c1" }];
    responses.push({ data: null, error: { message: "boom" } }, { data: rows });

    expect(await selectChatsWithSessions({ accountIds: ["acc-1"] })).toEqual(rows);
    expect(tables()).toEqual(["sessions", "chats"]);
  });

  it("returns null when both reads fail", async () => {
    responses.push(
      { data: null, error: { message: "boom" } },
      { data: null, error: { message: "boom" } },
    );

    expect(await selectChatsWithSessions({ accountIds: ["acc-1"] })).toBeNull();
  });
});
