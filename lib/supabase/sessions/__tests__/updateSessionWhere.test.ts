import { beforeEach, describe, expect, it, vi } from "vitest";
import supabase from "@/lib/supabase/serverClient";
import { updateSessionWhere } from "@/lib/supabase/sessions/updateSessionWhere";

vi.mock("@/lib/supabase/serverClient", () => ({ default: { from: vi.fn() } }));

const query = { update: vi.fn(), eq: vi.fn(), match: vi.fn(), is: vi.fn(), select: vi.fn() };

describe("updateSessionWhere", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.update.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.match.mockReturnValue(query);
    query.is.mockReturnValue(query);
    vi.mocked(supabase.from).mockReturnValue(query as never);
  });

  it("matches values exactly and nulls with is, and reports a changed row", async () => {
    query.select.mockResolvedValue({ data: [{ id: "s" }], error: null });
    const updates = { lifecycle_run_id: "new" };
    expect(
      await updateSessionWhere("s", { lifecycle_run_id: null, lifecycle_state: "active" }, updates),
    ).toBe(true);
    expect(query.update).toHaveBeenCalledWith(updates);
    expect(query.eq.mock.calls).toEqual([["id", "s"]]);
    expect(query.match.mock.calls).toEqual([[{ lifecycle_state: "active" }]]);
    expect(query.is.mock.calls).toEqual([["lifecycle_run_id", null]]);
  });

  it("reports false when the row no longer matches", async () => {
    query.select.mockResolvedValue({ data: [], error: null });
    expect(await updateSessionWhere("s", { lifecycle_run_id: "old" }, {})).toBe(false);
  });

  it("throws when the write fails, so a failure is not mistaken for a lost lease", async () => {
    query.select.mockResolvedValue({ data: null, error: { message: "down" } });
    await expect(updateSessionWhere("s", { lifecycle_run_id: "old" }, {})).rejects.toThrow("down");
  });
});
