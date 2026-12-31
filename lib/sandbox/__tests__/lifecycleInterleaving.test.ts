import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearLifecycleRunIdIfOwned } from "@/app/workflows/clearLifecycleRunIdIfOwned";
import { evaluateSandboxLifecycle } from "@/lib/sandbox/evaluateSandboxLifecycle";
import { runKick } from "@/lib/sandbox/runKick";

/** One shared session row. `beforeCall` lets another actor run before any database or sandbox call. */
const world = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  stream: null as string | null,
  startedRunId: null as string | null,
  log: [] as string[],
  calls: 0,
  interruptAt: -1,
  interrupt: async () => {},
}));
const beforeCall = async () => {
  if (world.calls++ === world.interruptAt) {
    world.log.push("interrupt");
    await world.interrupt();
  }
};

vi.mock("@/app/workflows/sandboxLifecycleWorkflow", () => ({ sandboxLifecycleWorkflow: vi.fn() }));
vi.mock("workflow/api", () => ({
  start: async (_workflow: unknown, [, , runId]: [string, string, string]) => {
    await beforeCall();
    world.startedRunId = runId;
    world.log.push("started");
    return { runId: "wrun" };
  },
}));
vi.mock("@/lib/sandbox/factory", () => ({
  connectSandbox: async () => {
    await beforeCall();
    world.log.push("connected");
    return {
      stop: async () => {
        world.log.push("stopping");
        await beforeCall();
        world.log.push("stopped");
      },
    };
  },
}));
vi.mock("@/lib/supabase/chats/selectChatIdsWithActiveStream", () => ({
  selectChatIdsWithActiveStream: async () => {
    await beforeCall();
    return world.stream ? [{ id: "c" }] : [];
  },
}));
vi.mock("@/lib/supabase/sessions/selectSessions", () => ({
  selectSessions: async () => {
    await beforeCall();
    return [{ ...world.row }];
  },
}));
vi.mock("@/lib/supabase/sessions/updateSession", () => ({
  updateSession: async (_id: string, updates: object) => {
    await beforeCall();
    return Object.assign(world.row, updates);
  },
}));
vi.mock("@/lib/supabase/sessions/updateSessionWhere", () => ({
  updateSessionWhere: async (_id: string, where: object, updates: object) => {
    await beforeCall();
    if (Object.entries(where).some(([key, value]) => world.row[key] !== value)) return false;
    Object.assign(world.row, updates);
    return true;
  },
}));

const evaluate = () => evaluateSandboxLifecycle("s", "sandbox-created", "current");
const kick = () => runKick({ sessionId: "s", reason: "status-check-overdue" });
const startTurn = async () => {
  world.stream = "wrun_turn";
  Object.assign(world.row, {
    lifecycle_state: "active",
    hibernate_after: new Date(Date.now() + 300_000).toISOString(),
  });
};
const archive = async () => {
  Object.assign(world.row, {
    status: "archived",
    lifecycle_state: "archived",
    lifecycle_run_id: null,
  });
};

/** An overdue session whose lease belongs to `current`. The interrupt runs before call number `at`. */
function reset(at: number) {
  Object.assign(world, { stream: null, startedRunId: null, log: [], calls: 0, interruptAt: at });
  world.row = {
    id: "s",
    status: "running",
    lifecycle_state: "active",
    lifecycle_run_id: "current",
    sandbox_state: { type: "vercel", sandboxName: "box" },
    sandbox_expires_at: null,
    hibernate_after: new Date(0).toISOString(),
    last_activity_at: new Date(0).toISOString(),
  };
}

/** Runs `actor` once per call it makes, letting `other` in before that call. */
async function atEveryCall(
  actor: () => Promise<unknown>,
  other: () => Promise<unknown>,
  check: (log: string[], at: number) => void,
) {
  for (let at = 0; at < 20; at++) {
    reset(at);
    world.interrupt = async () => void (await other());
    await actor();
    if (!world.log.includes("interrupt")) return expect(at).toBeGreaterThan(3);
    check(world.log, at);
  }
  throw new Error("actor never ran uninterrupted");
}

describe("lifecycle runs interleaved at every database and sandbox call", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  const exactlyOneActs = (log: string[]) =>
    expect(log.filter(entry => entry === "started" || entry === "stopped")).toHaveLength(1);

  it("lets either the current run pause or a new run start, never both, when a kick cuts in", () =>
    atEveryCall(evaluate, kick, exactlyOneActs));

  it("lets either act, never both, when the current run wakes during a kick", () =>
    atEveryCall(kick, evaluate, (log, at) => {
      // At 0 the pause completes before the kick reads anything, so nothing overlaps.
      if (at > 0) exactlyOneActs(log);
    }));

  it("starts one run when two kicks read the same lease", () =>
    atEveryCall(kick, kick, (log, at) => {
      if (at === 1 || at === 2) exactlyOneActs(log);
    }));

  // The current run can end without pausing, for example after a failed session read.
  it("keeps a replacement run's lease when it takes over while the current run releases", async () => {
    for (const at of [0, 1]) {
      reset(at);
      world.interrupt = kick;
      await clearLifecycleRunIdIfOwned("s", "current");
      if (!world.log.includes("interrupt")) await kick();

      expect(world.row.lifecycle_run_id).toBe(world.startedRunId);
      expect(await evaluateSandboxLifecycle("s", "sandbox-created", world.startedRunId!)).toEqual({
        action: "hibernated",
      });
      expect(world.log.filter(entry => entry === "stopped")).toHaveLength(1);
    }
  });

  // A turn that starts once the stop request is on its way cannot be seen in time.
  it("does not pause when a turn starts at any point before the stop request itself", () =>
    atEveryCall(evaluate, startTurn, log => {
      const stopAt = log.indexOf("stopping");
      if (stopAt >= 0) expect(log.indexOf("interrupt")).toBeGreaterThan(stopAt);
    }));

  it("does not touch the sandbox when the session is archived before the claim", () =>
    atEveryCall(evaluate, archive, (log, at) => {
      if (at <= 2) expect(log).toEqual(["interrupt"]);
    }));
});
