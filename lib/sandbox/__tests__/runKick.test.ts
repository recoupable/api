import { beforeEach, describe, expect, it, vi } from "vitest";
import { start } from "workflow/api";
import { sandboxLifecycleWorkflow } from "@/app/workflows/sandboxLifecycleWorkflow";
import { runKick } from "@/lib/sandbox/runKick";
import { selectChatIdsWithActiveStream } from "@/lib/supabase/chats/selectChatIdsWithActiveStream";
import { selectSessions } from "@/lib/supabase/sessions/selectSessions";
import { updateSessionWhere } from "@/lib/supabase/sessions/updateSessionWhere";

vi.mock("workflow/api", () => ({ start: vi.fn() }));
vi.mock("@/app/workflows/sandboxLifecycleWorkflow", () => ({ sandboxLifecycleWorkflow: vi.fn() }));
vi.mock("@/lib/supabase/chats/selectChatIdsWithActiveStream", () => ({
  selectChatIdsWithActiveStream: vi.fn(),
}));
vi.mock("@/lib/supabase/sessions/selectSessions", () => ({ selectSessions: vi.fn() }));
vi.mock("@/lib/supabase/sessions/updateSessionWhere", () => ({ updateSessionWhere: vi.fn() }));

const kick = () => runKick({ sessionId: "s", reason: "status-check-overdue" });
const givenLease = (lease: string | null, overdueMs: number) => {
  const row = {
    id: "s",
    status: "running",
    lifecycle_state: "active",
    lifecycle_run_id: lease,
    sandbox_state: { type: "vercel", sandboxName: "box" },
    sandbox_expires_at: null,
    hibernate_after: new Date(Date.now() - overdueMs).toISOString(),
  };
  vi.mocked(selectSessions).mockImplementation(async () => [{ ...row }] as never);
};
const givenStream = (running: boolean) =>
  vi.mocked(selectChatIdsWithActiveStream).mockResolvedValue(running ? [{ id: "c" }] : []);

describe("runKick", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(start).mockResolvedValue({ runId: "wrun" } as never);
    vi.mocked(updateSessionWhere).mockResolvedValue(true);
    givenStream(false);
  });

  it("keeps the current run while a chat turn is still running", async () => {
    givenLease("current", 10 * 60_000);
    givenStream(true);
    await kick();
    expect(updateSessionWhere).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("keeps the current run when the chats cannot be read", async () => {
    givenLease("current", 10 * 60_000);
    vi.mocked(selectChatIdsWithActiveStream).mockResolvedValue(null);
    await kick();
    expect(start).not.toHaveBeenCalled();
  });

  it("replaces an overdue run once no turn is running", async () => {
    givenLease("dead", 10 * 60_000);
    await kick();
    expect(updateSessionWhere).toHaveBeenCalledExactlyOnceWith(
      "s",
      { lifecycle_run_id: "dead", lifecycle_state: "active" },
      { lifecycle_run_id: expect.stringMatching(/^lifecycle:/) },
    );
    const [[, , { lifecycle_run_id: runId }]] = vi.mocked(updateSessionWhere).mock.calls;
    expect(start).toHaveBeenCalledExactlyOnceWith(sandboxLifecycleWorkflow, [
      "s",
      "status-check-overdue",
      runId,
    ]);
  });

  it("starts nothing when the lease changed since it was read", async () => {
    givenLease("dead", 10 * 60_000);
    vi.mocked(updateSessionWhere).mockResolvedValue(false);
    await kick();
    expect(start).not.toHaveBeenCalled();
  });

  it("releases only its own lease when the start fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    givenLease(null, 0);
    vi.mocked(start).mockRejectedValue(new Error("down"));
    await kick();
    const [[, , { lifecycle_run_id: runId }]] = vi.mocked(updateSessionWhere).mock.calls;
    expect(updateSessionWhere).toHaveBeenLastCalledWith(
      "s",
      { lifecycle_run_id: runId },
      { lifecycle_run_id: null },
    );
  });

  it("starts a run during a turn when none holds the lease", async () => {
    givenLease(null, 10 * 60_000);
    givenStream(true);
    await kick();
    expect(start).toHaveBeenCalledOnce();
  });

  it("leaves a run alone within the grace period without reading chats", async () => {
    givenLease("current", 60_000);
    await kick();
    expect(start).not.toHaveBeenCalled();
    expect(selectChatIdsWithActiveStream).not.toHaveBeenCalled();
  });
});
