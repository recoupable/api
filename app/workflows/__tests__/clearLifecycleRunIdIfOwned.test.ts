import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearLifecycleRunIdIfOwned } from "@/app/workflows/clearLifecycleRunIdIfOwned";
import { updateSessionWhere } from "@/lib/supabase/sessions/updateSessionWhere";

vi.mock("@/lib/supabase/sessions/updateSessionWhere", () => ({ updateSessionWhere: vi.fn() }));

describe("clearLifecycleRunIdIfOwned", () => {
  beforeEach(() => vi.clearAllMocks());

  it("releases the lease only while this run still holds it", async () => {
    vi.mocked(updateSessionWhere).mockResolvedValue(false);
    await clearLifecycleRunIdIfOwned("s", "mine");
    expect(vi.mocked(updateSessionWhere).mock.calls).toEqual([
      ["s", { lifecycle_run_id: "mine" }, { lifecycle_run_id: null }],
    ]);
  });

  it("logs a failed release and lets the run finish", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(updateSessionWhere).mockRejectedValue(new Error("down"));
    await expect(clearLifecycleRunIdIfOwned("s", "mine")).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledOnce();
  });
});
