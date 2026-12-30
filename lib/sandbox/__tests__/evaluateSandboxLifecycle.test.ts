import { beforeEach, describe, expect, it, vi } from "vitest";
import { connectSandbox } from "@/lib/sandbox/factory";
import { evaluateSandboxLifecycle } from "@/lib/sandbox/evaluateSandboxLifecycle";
import { hasActiveStreamForSession } from "@/lib/sandbox/hasActiveStreamForSession";
import { selectSessions } from "@/lib/supabase/sessions/selectSessions";
import { updateSession } from "@/lib/supabase/sessions/updateSession";
import { updateSessionWhere } from "@/lib/supabase/sessions/updateSessionWhere";

vi.mock("@/lib/sandbox/factory", () => ({ connectSandbox: vi.fn() }));
vi.mock("@/lib/sandbox/hasActiveStreamForSession", () => ({ hasActiveStreamForSession: vi.fn() }));
vi.mock("@/lib/supabase/sessions/selectSessions", () => ({ selectSessions: vi.fn() }));
vi.mock("@/lib/supabase/sessions/updateSession", () => ({ updateSession: vi.fn() }));
vi.mock("@/lib/supabase/sessions/updateSessionWhere", () => ({ updateSessionWhere: vi.fn() }));

const stop = vi.fn();
const overdue = {
  id: "s",
  status: "running",
  lifecycle_state: "active",
  lifecycle_run_id: "mine",
  sandbox_state: { type: "vercel", sandboxName: "box" },
  sandbox_expires_at: null,
  hibernate_after: new Date(0).toISOString(),
  last_activity_at: new Date(0).toISOString(),
};
const givenSession = (patch = {}) =>
  vi.mocked(selectSessions).mockResolvedValue([{ ...overdue, ...patch }] as never);
const evaluate = () => evaluateSandboxLifecycle("s", "sandbox-created", "mine");

describe("evaluateSandboxLifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(hasActiveStreamForSession).mockResolvedValue(false);
    vi.mocked(updateSessionWhere).mockResolvedValue(true);
    vi.mocked(connectSandbox).mockResolvedValue({ stop } as never);
    givenSession();
  });

  it("pauses an overdue sandbox when this run holds the lease", async () => {
    expect(await evaluate()).toEqual({ action: "hibernated" });
    expect(stop).toHaveBeenCalledOnce();
  });

  it("defers without writing when a turn is already running", async () => {
    vi.mocked(hasActiveStreamForSession).mockResolvedValue(true);
    expect(await evaluate()).toEqual({ action: "skipped", reason: "active-workflow" });
    expect(updateSessionWhere).not.toHaveBeenCalled();
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("restores the active state when a turn starts while pausing", async () => {
    vi.mocked(hasActiveStreamForSession).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await evaluate()).toEqual({ action: "skipped", reason: "active-workflow" });
    expect(updateSession).toHaveBeenLastCalledWith(
      "s",
      expect.objectContaining({ lifecycle_state: "active" }),
    );
    expect(stop).not.toHaveBeenCalled();
  });

  it("leaves the sandbox alone when this run no longer holds the lease", async () => {
    vi.mocked(updateSessionWhere).mockResolvedValue(false);
    expect(await evaluate()).toEqual({ action: "skipped", reason: "run-replaced" });
    expect(updateSessionWhere).toHaveBeenCalledExactlyOnceWith(
      "s",
      { lifecycle_run_id: "mine" },
      { lifecycle_state: "hibernating", lifecycle_error: null },
    );
    expect(connectSandbox).not.toHaveBeenCalled();
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("fails the step without touching anything when the claim cannot be written", async () => {
    vi.mocked(updateSessionWhere).mockRejectedValue(new Error("down"));
    await expect(evaluate()).rejects.toThrow("down");
    expect(connectSandbox).not.toHaveBeenCalled();
    expect(updateSession).not.toHaveBeenCalled();
  });
});
