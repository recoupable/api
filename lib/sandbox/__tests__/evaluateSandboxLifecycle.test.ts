import { beforeEach, describe, expect, it, vi } from "vitest";
import { connectSandbox } from "@/lib/sandbox/factory";
import { evaluateSandboxLifecycle } from "@/lib/sandbox/evaluateSandboxLifecycle";
import { hasActiveStreamForSession } from "@/lib/sandbox/hasActiveStreamForSession";
import { selectSessions } from "@/lib/supabase/sessions/selectSessions";
import { updateSession } from "@/lib/supabase/sessions/updateSession";

vi.mock("@/lib/sandbox/factory", () => ({ connectSandbox: vi.fn() }));
vi.mock("@/lib/sandbox/hasActiveStreamForSession", () => ({ hasActiveStreamForSession: vi.fn() }));
vi.mock("@/lib/supabase/sessions/selectSessions", () => ({ selectSessions: vi.fn() }));
vi.mock("@/lib/supabase/sessions/updateSession", () => ({ updateSession: vi.fn() }));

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

  it.each([
    ["a newer run holds the lease", { lifecycle_run_id: "newer" }],
    [
      "a newer run already paused the sandbox",
      { lifecycle_run_id: null, lifecycle_state: "hibernated" },
    ],
    [
      "the session was archived and restored",
      { lifecycle_run_id: null, lifecycle_state: null, hibernate_after: null },
    ],
  ])("leaves the sandbox alone when %s", async (_name, patch) => {
    givenSession(patch);
    expect(await evaluate()).toEqual({ action: "skipped", reason: "run-replaced" });
    expect(connectSandbox).not.toHaveBeenCalled();
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("still pauses an active session whose lease was cleared without a replacement", async () => {
    givenSession({ lifecycle_run_id: null });
    expect(await evaluate()).toEqual({ action: "hibernated" });
  });
});
