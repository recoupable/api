import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reclaimStaleSongstatsBackfillRows } from "../updateSongstatsBackfillQueue";

const { fetchFixture } = vi.hoisted(() => ({ fetchFixture: vi.fn() }));

vi.mock("@/lib/supabase/serverClient", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return {
    default: createClient("https://fixture.invalid", "synthetic-fixture-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fetchFixture },
    }),
  };
});

describe("reclaimStaleSongstatsBackfillRows", () => {
  beforeEach(() => {
    fetchFixture.mockReset();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T07:00:00Z"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([0, 1250])(
    "counts %i rows in a single filtered PATCH without a projection",
    async count => {
      fetchFixture.mockImplementation(async (raw, options) => {
        const url = new URL(raw);
        const prefer = new Headers(options.headers).get("Prefer");
        // Some PostgREST versions reapply the OR to the returned columns.
        if (url.searchParams.has("or") && prefer?.includes("return=representation")) {
          return Response.json(
            { code: "42703", message: "column fixture.status does not exist" },
            {
              status: 400,
            },
          );
        }
        const range = count ? `0-${count - 1}/${count}` : "*/0";
        return new Response(null, { status: 204, headers: { "Content-Range": range } });
      });

      await expect(reclaimStaleSongstatsBackfillRows()).resolves.toBe(count);

      expect(fetchFixture).toHaveBeenCalledTimes(1);
      const [raw, options] = fetchFixture.mock.calls[0];
      const url = new URL(raw);
      expect(url.pathname).toBe("/rest/v1/songstats_backfill_queue");
      expect(options.method).toBe("PATCH");
      expect(JSON.parse(options.body)).toEqual({ status: "pending" });
      expect(url.searchParams.get("or")).toBe(
        "(status.eq.failed,and(status.eq.in_progress,updated_at.lt.2026-01-01T06:00:00.000Z))",
      );
      expect(url.searchParams.has("select")).toBe(false);
      expect(new Headers(options.headers).get("Prefer")).toBe("count=exact");
    },
  );

  it.each([undefined, "*/*", "*/-1"])(
    "rejects an unavailable or invalid count (%s)",
    async range => {
      const headers = new Headers();
      if (range) headers.set("Content-Range", range);
      fetchFixture.mockResolvedValue(new Response(null, { status: 204, headers }));
      await expect(reclaimStaleSongstatsBackfillRows()).rejects.toThrow(/count/i);
    },
  );

  it("propagates database errors", async () => {
    fetchFixture.mockResolvedValue(Response.json({ message: "boom" }, { status: 400 }));
    await expect(reclaimStaleSongstatsBackfillRows()).rejects.toThrow(
      "Failed to reclaim stale songstats backfill rows: boom",
    );
  });
});
