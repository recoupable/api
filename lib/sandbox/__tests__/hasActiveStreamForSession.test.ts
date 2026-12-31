import { beforeEach, describe, expect, it, vi } from "vitest";
import { hasActiveStreamForSession } from "@/lib/sandbox/hasActiveStreamForSession";

const { respond } = vi.hoisted(() => ({ respond: vi.fn<(url: URL) => Response>() }));
// The real SDK builds each request; only the network is replaced.
vi.mock("@/lib/supabase/serverClient", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return {
    default: createClient("https://synthetic.invalid", "synthetic-key", {
      global: { fetch: async input => respond(new URL(String(input))) },
    }),
  };
});

const MAX_ROWS = 1000;
type Chat = { id: string; session_id: string; active_stream_id: string | null; title: string };
const chat = (index: number, active: string | null = null, session = "s"): Chat => ({
  id: `chat-${index}`,
  session_id: session,
  active_stream_id: active,
  title: "Synthetic",
});

/** Applies the request's own filters, then the API's row cap, as PostgREST does. */
function serve(rows: Chat[]) {
  respond.mockImplementation(url => {
    const query = url.searchParams;
    let found = rows;
    for (const column of ["session_id", "active_stream_id"] as const) {
      const filter = query.get(column);
      if (filter === null) continue;
      if (filter === "not.is.null") found = found.filter(row => row[column] !== null);
      else if (filter.startsWith("eq."))
        found = found.filter(row => row[column] === filter.slice(3));
      else throw new Error(`Unexpected filter ${column}=${filter}`);
    }
    found = found.slice(0, Math.min(Number(query.get("limit") ?? MAX_ROWS), MAX_ROWS));
    return Response.json(query.get("select") === "id" ? found.map(({ id }) => ({ id })) : found);
  });
}

describe("hasActiveStreamForSession", () => {
  beforeEach(() => {
    respond.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("asks the database for one streaming chat in this session", async () => {
    serve([chat(1, "wrun_1")]);
    expect(await hasActiveStreamForSession("s")).toBe(true);
    expect(respond).toHaveBeenCalledTimes(1);
    const url = respond.mock.calls[0][0];
    expect(url.pathname).toBe("/rest/v1/chats");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      select: "id",
      session_id: "eq.s",
      active_stream_id: "not.is.null",
      limit: "1",
    });
  });

  it("finds the only streaming chat past the API's row cap", async () => {
    serve([...Array.from({ length: MAX_ROWS }, (_, i) => chat(i)), chat(MAX_ROWS, "wrun_1")]);
    expect(await hasActiveStreamForSession("s")).toBe(true);
  });

  it("ignores a stream in another session", async () => {
    serve([chat(1), chat(2, "wrun_other", "other")]);
    expect(await hasActiveStreamForSession("s")).toBe(false);
  });

  it.each([
    ["no chats", []],
    ["only idle chats", [chat(1), chat(2)]],
  ])("reports no stream with %s", async (_name, rows) => {
    serve(rows);
    expect(await hasActiveStreamForSession("s")).toBe(false);
  });

  it.each([
    ["a failed query", () => Response.json({ message: "down" }, { status: 500 })],
    ["a null body", () => Response.json(null)],
    ["a body that is not a list", () => Response.json({ rows: [] })],
    ["a body that is not JSON", () => new Response("<html>")],
    [
      "a network failure",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("treats %s as possibly streaming", async (_name, reply) => {
    respond.mockImplementation(reply);
    expect(await hasActiveStreamForSession("s")).toBe(true);
  });
});
