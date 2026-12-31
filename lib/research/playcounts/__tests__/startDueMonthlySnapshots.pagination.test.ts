import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { start } from "workflow/api";
import { insertPlaycountSnapshot } from "@/lib/supabase/playcount_snapshots/insertPlaycountSnapshot";
import { startDueMonthlySnapshots } from "../startDueMonthlySnapshots";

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
vi.mock("@/lib/supabase/playcount_snapshots/insertPlaycountSnapshot", () => ({
  insertPlaycountSnapshot: vi.fn(),
}));
vi.mock("workflow/api", () => ({ start: vi.fn() }));
vi.mock("@/app/workflows/playcountSnapshotWorkflow", () => ({
  playcountSnapshotWorkflow: vi.fn(),
}));

const due = {
  id: "monthly",
  account: "acc_1",
  album_ids: ["album"],
  created_at: "2026-06-01T00:00:00Z",
};
const spend = (i: number) => ({
  id: `once-${i}`,
  created_at: "2026-07-02T00:00:00Z",
  estimated_cost_usd: 0.003,
});
const fullPage = Array.from({ length: 1000 }, (_, i) => spend(i));

function page(rows: unknown[], range: string) {
  return Response.json(rows, { headers: { "Content-Range": range } });
}

describe("monthly snapshot admission across database pages", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-10T07:00:00Z"));
    vi.stubEnv("SNAPSHOT_MONTHLY_CAP_USD", "3.005");
    vi.mocked(insertPlaycountSnapshot).mockResolvedValue({ id: "new" } as never);
    fetchFixture.mockResolvedValueOnce(page([due], "0-0/1"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("admits one capture after an exactly full page without reading past the end", async () => {
    // 1,000 prior estimates and this capture exactly meet the ceiling.
    vi.stubEnv("SNAPSHOT_MONTHLY_CAP_USD", "3.003");
    fetchFixture.mockResolvedValueOnce(page(fullPage, "0-999/1000"));

    expect(await startDueMonthlySnapshots()).toEqual({ started: 1, blocked: 0, deferred: 0 });

    expect(fetchFixture).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(1);
    expect(new Headers(fetchFixture.mock.calls[1][1].headers).get("Prefer")).toBe("count=exact");
  });

  it("includes the extra row that would put a capture over budget", async () => {
    fetchFixture
      .mockResolvedValueOnce(page(fullPage, "0-999/1001"))
      .mockResolvedValueOnce(page([spend(1000)], "1000-1000/1001"));

    expect(await startDueMonthlySnapshots()).toEqual({ started: 0, blocked: 1, deferred: 0 });

    expect(fetchFixture).toHaveBeenCalledTimes(3);
    for (const [i, [raw, options]] of fetchFixture.mock.calls.slice(1).entries()) {
      const params = new URL(raw).searchParams;
      expect(params.get("account")).toBe("eq.acc_1");
      expect(params.get("created_at")).toBe("gte.2026-07-01T00:00:00.000Z");
      expect(params.has("schedule")).toBe(false);
      expect(params.get("order")).toBe("created_at.desc,id.desc");
      expect(params.get("offset")).toBe(String(i * 1000));
      expect(new Headers(options.headers).get("Prefer")).toBe("count=exact");
    }
    expect(insertPlaycountSnapshot).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("continues after a smaller server page and admits work when the total fits", async () => {
    fetchFixture
      .mockResolvedValueOnce(page([spend(0)], "0-0/2"))
      .mockResolvedValueOnce(page([spend(1)], "1-1/2"));

    expect(await startDueMonthlySnapshots()).toEqual({ started: 1, blocked: 0, deferred: 0 });
    expect(new URL(fetchFixture.mock.calls[2][0]).searchParams.get("offset")).toBe("1");
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("requires a count even when the first spend page is empty", async () => {
    fetchFixture.mockResolvedValueOnce(page([], "*/*"));

    await expect(startDueMonthlySnapshots()).rejects.toThrow(/playcount/i);
    expect(insertPlaycountSnapshot).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("admits a verified zero spend total", async () => {
    fetchFixture.mockResolvedValueOnce(page([], "*/0"));

    expect(await startDueMonthlySnapshots()).toEqual({ started: 1, blocked: 0, deferred: 0 });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["query failed", () => Response.json({ message: "synthetic failure" }, { status: 400 })],
    ["missing count", () => page([spend(1000)], "1000-1000/*")],
    ["changed count", () => page([spend(1000)], "1000-1000/1002")],
    ["empty page", () => page([], "*/1001")],
    ["repeated row", () => page([spend(0)], "1000-1000/1001")],
  ] as const)("fails closed when a later page is unreliable (%s)", async (_, next) => {
    fetchFixture.mockResolvedValueOnce(page(fullPage, "0-999/1001")).mockResolvedValueOnce(next());

    await expect(startDueMonthlySnapshots()).rejects.toThrow(/playcount/i);
    expect(fetchFixture).toHaveBeenCalledTimes(3);
    expect(insertPlaycountSnapshot).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
});
