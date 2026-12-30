import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoverSkills } from "@/lib/skills/discoverSkills";

const ROOT = "/home/agent/.agents/skills";

function apiError(status: number, retryAfter?: number) {
  const headers = retryAfter === undefined ? {} : { "retry-after": String(retryAfter) };
  return Object.assign(new Error(`Status code ${status} is not ok`), {
    response: new Response("{}", { status, headers }),
  });
}

const skill = (name: string, description = name) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n`;

/** Files keyed by path; `fail` runs before each request and may throw. */
function makeSandbox(files: Record<string, string>, fail: (op: string, path: string) => void) {
  const names = [...new Set(Object.keys(files).map(p => p.slice(ROOT.length + 1).split("/")[0]!))];
  const request = async <T>(op: string, path: string, answer: () => T) => {
    await Promise.resolve();
    fail(op, path);
    return answer();
  };
  return {
    stat: (p: string) => request("stat", p, () => ({ isDirectory: () => true })),
    readdir: (p: string) =>
      request("readdir", p, () => names.map(name => ({ name, isDirectory: () => true }))),
    access: (p: string) =>
      request("access", p, () => {
        if (!(p in files)) throw new Error(`ENOENT: no such file or directory, access '${p}'`);
      }),
    readFile: (p: string) => request("readFile", p, () => files[p]),
  };
}

describe("loading skills when the sandbox refuses requests", () => {
  const error = vi.spyOn(console, "error");
  beforeEach(() => {
    vi.useFakeTimers();
    error.mockReset().mockImplementation(() => {});
  });
  afterEach(() => vi.useRealTimers());

  async function run(sandbox: unknown) {
    const started = Date.now();
    const pending = discoverSkills(sandbox as never, [ROOT]);
    let elapsed = 0;
    void pending.then(() => (elapsed = Date.now() - started));
    await vi.runAllTimersAsync();
    const skills = await pending;
    return { skills, elapsed };
  }

  it.each(["access", "readFile"])(
    "waits as asked, then keeps the first duplicate when its %s was throttled",
    async throttled => {
      let refused = false;
      const sandbox = makeSandbox(
        {
          [`${ROOT}/a/SKILL.md`]: skill("Same", "first"),
          [`${ROOT}/a/skill.md`]: skill("wrong-file"),
          [`${ROOT}/b/SKILL.md`]: skill("same", "second"),
        },
        (op, path) => {
          if (refused || op !== throttled || !path.includes("/a/")) return;
          refused = true;
          throw apiError(429, 60);
        },
      );
      const { skills, elapsed } = await run(sandbox);
      expect(skills.map(s => [s.description, s.filename])).toEqual([["first", "SKILL.md"]]);
      expect(elapsed).toBe(60_000);
      expect(error).not.toHaveBeenCalled();
    },
  );

  it("finishes one at a time after a refusal", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`${ROOT}/s${i}/SKILL.md`, skill(`s${i}`)]),
    );
    let refusals = 0;
    let active = 0;
    let peakAfterRefusal = 0;
    const sandbox = makeSandbox(files, op => {
      if (op === "access" && refusals < 1) {
        refusals++;
        throw apiError(429, 25);
      }
    });
    const read = sandbox.readFile;
    sandbox.readFile = async path => {
      active++;
      if (Date.now() >= start + 25_000) peakAfterRefusal = Math.max(peakAfterRefusal, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return read(path);
    };
    const start = Date.now();
    const { skills } = await run(sandbox);
    expect(skills.map(s => s.name)).toEqual(Array.from({ length: 12 }, (_, i) => `s${i}`));
    expect(peakAfterRefusal).toBe(1);
  });

  it("does not wait past the limit, tries each skill once more and logs what it lost", async () => {
    let requests = 0;
    const sandbox = makeSandbox(
      { [`${ROOT}/a/SKILL.md`]: skill("a"), [`${ROOT}/b/SKILL.md`]: skill("b") },
      (op, path) => {
        if (op !== "access") return;
        requests++;
        if (path.includes("/a/")) throw apiError(429, 90);
      },
    );
    const { skills, elapsed } = await run(sandbox);
    expect(skills.map(s => s.name)).toEqual(["b"]);
    expect(elapsed).toBe(0);
    expect(requests).toBeLessThanOrEqual(4);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]![0]).toContain(`${ROOT}/a`);
  });

  it("stops waiting when every retry is refused", async () => {
    let requests = 0;
    const sandbox = makeSandbox(
      { [`${ROOT}/a/SKILL.md`]: skill("a"), [`${ROOT}/b/SKILL.md`]: skill("b") },
      op => {
        if (op !== "access") return;
        requests++;
        throw apiError(429, 21);
      },
    );
    const { skills, elapsed } = await run(sandbox);
    expect(skills).toEqual([]);
    expect(elapsed).toBeLessThanOrEqual(65_000);
    expect(requests).toBeLessThanOrEqual(8);
    expect(error).toHaveBeenCalledTimes(2);
  });

  it("adds no wait of its own when the client already spent a long time retrying", async () => {
    const sandbox = makeSandbox({ [`${ROOT}/a/SKILL.md`]: skill("a") }, () => {});
    let attempts = 0;
    sandbox.access = async () => {
      attempts++;
      await new Promise(resolve => setTimeout(resolve, 100_000));
      throw apiError(429, 20);
    };
    const { skills, elapsed } = await run(sandbox);
    expect(skills).toEqual([]);
    expect(attempts).toBe(2);
    expect(elapsed).toBe(200_000);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it.each(["stat", "readdir"])("retries a throttled folder %s", async throttled => {
    let refused = false;
    const sandbox = makeSandbox({ [`${ROOT}/a/SKILL.md`]: skill("a") }, op => {
      if (refused || op !== throttled) return;
      refused = true;
      throw apiError(429, 30);
    });
    const { skills } = await run(sandbox);
    expect(skills.map(s => s.name)).toEqual(["a"]);
  });

  it("logs a skill the sandbox will not let it read, without retrying", async () => {
    let reads = 0;
    const sandbox = makeSandbox(
      { [`${ROOT}/a/SKILL.md`]: skill("a"), [`${ROOT}/b/SKILL.md`]: skill("b") },
      (op, path) => {
        if (op !== "readFile" || !path.includes("/a/")) return;
        reads++;
        throw apiError(400);
      },
    );
    const { skills } = await run(sandbox);
    expect(skills.map(s => s.name)).toEqual(["b"]);
    expect(reads).toBe(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("stays quiet about folders that have no skill file", async () => {
    const sandbox = makeSandbox({ [`${ROOT}/notes/README.md`]: "x" }, () => {});
    expect((await run(sandbox)).skills).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });
});
