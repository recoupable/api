import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoverSkills } from "@/lib/skills/discoverSkills";

const ROOT = "/home/agent/.agents/skills";

function apiError(status: number, retryAfter?: string) {
  const headers = retryAfter === undefined ? {} : { "retry-after": retryAfter };
  return Object.assign(new Error(`Status code ${status} is not ok`), {
    response: new Response("{}", { status, headers }),
  });
}

const skill = (name: string, description = name) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n`;

/** Files keyed by path under ROOT; `fail` may throw instead of answering. Records every request. */
function makeSandbox(files: Record<string, string>, fail: (op: string, path: string) => void) {
  const sent: string[] = [];
  const request = async <T>(op: string, path: string, answer: () => T) => {
    sent.push(`${op} ${path.slice(ROOT.length + 1)}`.trim());
    await Promise.resolve();
    fail(op, path.slice(ROOT.length + 1));
    return answer();
  };
  const names = [...new Set(Object.keys(files).map(file => file.split("/")[0]!))];
  const lookup = (p: string) => files[p.slice(ROOT.length + 1)];
  const sandbox = {
    stat: (p: string) => request("stat", p, () => ({ isDirectory: () => true })),
    readdir: (p: string) =>
      request("readdir", p, () => names.map(name => ({ name, isDirectory: () => true }))),
    access: (p: string) =>
      request("access", p, () => {
        if (lookup(p) === undefined) throw new Error(`ENOENT: no such file, access '${p}'`);
      }),
    readFile: (p: string) => request("readFile", p, () => lookup(p)),
  };
  return { sandbox, sent };
}

describe("discoverSkills when the sandbox refuses requests", () => {
  const error = vi.spyOn(console, "error");
  beforeEach(() => {
    vi.useFakeTimers();
    error.mockReset().mockImplementation(() => {});
  });
  afterEach(() => vi.useRealTimers());

  const discover = async (sandbox: unknown) =>
    (await discoverSkills(sandbox as never, [ROOT])).map(s => `${s.name}/${s.filename}`);

  const two = { "a/SKILL.md": skill("a"), "b/SKILL.md": skill("b") };

  // Each request goes out at most once and nothing waits: the sandbox client
  // already does its own retries, and repeating a request it refused would land
  // inside the wait the sandbox asked for.
  it.each([
    ["stat", "", ["stat"], []],
    ["readdir", "", ["stat", "readdir"], []],
    [
      "access",
      "a/",
      ["stat", "readdir", "access a/SKILL.md", "access a/skill.md", "access b/SKILL.md"].concat(
        "readFile b/SKILL.md",
      ),
      ["b/SKILL.md"],
    ],
    [
      "readFile",
      "a/",
      ["stat", "readdir", "access a/SKILL.md", "readFile a/SKILL.md", "access b/SKILL.md"].concat(
        "readFile b/SKILL.md",
      ),
      ["b/SKILL.md"],
    ],
  ])("never repeats a refused %s or adds a wait", async (refusedOp, prefix, requests, found) => {
    const { sandbox, sent } = makeSandbox(two, (op, path) => {
      if (op === refusedOp && path.startsWith(prefix)) throw apiError(429, "60");
    });
    // Fake timers never advance here, so any wait would hang the test.
    expect(await discover(sandbox)).toEqual(found);
    expect(vi.getTimerCount()).toBe(0);
    expect(sent).toEqual(requests);
    expect(new Set(sent).size).toBe(sent.length);
    expect(error).toHaveBeenCalled();
    expect(error.mock.calls[0]![0]).toContain("Status code 429 is not ok (Retry-After: 60)");
  });

  it("still finds skill.md when only the SKILL.md check was refused", async () => {
    const { sandbox } = makeSandbox({ "a/skill.md": skill("a") }, (op, path) => {
      if (op === "access" && path === "a/SKILL.md") throw apiError(429, "60");
    });
    expect(await discover(sandbox)).toEqual(["a/skill.md"]);
  });

  it("uses the next duplicate, and logs it, when the first one could not be read", async () => {
    const { sandbox } = makeSandbox(
      { "a/SKILL.md": skill("Same", "first"), "b/SKILL.md": skill("same", "second") },
      (op, path) => {
        if (op === "readFile" && path === "a/SKILL.md") throw apiError(503);
      },
    );
    expect(await discover(sandbox)).toEqual(["same/SKILL.md"]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]![0]).toContain(`${ROOT}/a/SKILL.md: Status code 503 is not ok`);
  });

  it("logs a failure that has no HTTP status, such as a sandbox that stopped", async () => {
    const { sandbox, sent } = makeSandbox(two, op => {
      if (op === "readdir") throw new Error("Sandbox is stopped");
    });
    expect(await discover(sandbox)).toEqual([]);
    expect(sent).toEqual(["stat", "readdir"]);
    expect(error.mock.calls).toEqual([[`[sandbox] Could not read ${ROOT}: Sandbox is stopped`]]);
  });

  it("stays quiet about folders that have no skill file", async () => {
    const { sandbox } = makeSandbox({ "notes/README.md": "x" }, () => {});
    expect(await discover(sandbox)).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });
});
