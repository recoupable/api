import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { installGlobalSkills } from "@/lib/skills/installGlobalSkills";
import { resolveSandboxHomeDirectory } from "@/lib/sandbox/resolveSandboxHomeDirectory";

vi.mock("@/lib/sandbox/resolveSandboxHomeDirectory", () => ({
  resolveSandboxHomeDirectory: vi.fn(async () => "/home/agent"),
}));

type Reply = { success: boolean; exitCode?: number | null; stdout?: string; stderr?: string };

const exec = vi.fn();
const sandbox = { workingDirectory: "/workspace", exec } as never;
const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

const ref = (skillName: string, source = "recoupable/skills") => ({ source, skillName });
const REF_API = ref("recoup-api");
const REF_WORKSPACE = ref("artist-workspace");

const reply = (r: Reply) => ({ exitCode: r.success ? 0 : 1, stdout: "", stderr: "", ...r });
const namesIn = (command: string) => [...command.matchAll(/--skill '([^']*)'/g)].map(m => m[1]);
const installs = () =>
  exec.mock.calls.map(c => c[0] as string).filter(c => c.includes("npx skills add"));
const loggedErrors = () => errorSpy.mock.calls.map(c => String(c[0]));

/** Fake sandbox: `install` answers each `npx skills add`; the disk check lists what it wrote. */
function mockSandbox(install: (names: string[], command: string) => Reply & { wrote?: string[] }) {
  let fresh: string[] = [];
  exec.mockImplementation(async (command: string) => {
    if (!command.includes("npx skills add")) {
      const stdout = fresh.map(n => `/home/agent/.agents/skills/${n}/SKILL.md`).join("\n");
      return reply({ success: true, stdout });
    }
    const result = install(namesIn(command), command);
    fresh = result.wrote ?? (result.success ? namesIn(command) : []);
    return reply(result);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveSandboxHomeDirectory).mockResolvedValue("/home/agent");
  mockSandbox(() => ({ success: true }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("installGlobalSkills", () => {
  it("returns immediately when given an empty list", async () => {
    await installGlobalSkills({ sandbox, globalSkillRefs: [] });
    expect(exec).not.toHaveBeenCalled();
  });

  it("installs every skill from one source with a single command", async () => {
    await installGlobalSkills({ sandbox, globalSkillRefs: [REF_API, REF_WORKSPACE] });

    expect(installs()).toHaveLength(1);
    expect(installs()[0]).toContain(
      "HOME='/home/agent' npx skills add 'recoupable/skills' --skill 'recoup-api' --skill 'artist-workspace' --agent amp -g -y --copy",
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("runs one command per source, in order", async () => {
    const other = ref("other-skill", "acme/two");
    await installGlobalSkills({ sandbox, globalSkillRefs: [REF_API, other, REF_WORKSPACE] });

    expect(installs().map(namesIn)).toEqual([["recoup-api", "artist-workspace"], ["other-skill"]]);
  });

  it("runs a lone skill exactly as before, with no disk check", async () => {
    await installGlobalSkills({ sandbox, globalSkillRefs: [REF_API] });

    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls[0][0]).toBe(
      "HOME='/home/agent' npx skills add 'recoupable/skills' --skill 'recoup-api' --agent amp -g -y --copy",
    );
    expect(exec.mock.calls[0][1]).toBe("/workspace");
  });

  it("dedupes duplicate refs via the schema before installing", async () => {
    await installGlobalSkills({ sandbox, globalSkillRefs: [REF_API, REF_API] });
    expect(installs().map(namesIn)).toEqual([["recoup-api"]]);
  });

  it("shell-escapes sources and names", async () => {
    await installGlobalSkills({ sandbox, globalSkillRefs: [ref("a'b", "o'x/$(id)")] });
    expect(installs()[0]).toContain(`'o'\\''x/$(id)' --skill 'a'\\''b'`);
  });

  it("retries and names a skill the CLI silently skipped (exit 0, not on disk)", async () => {
    mockSandbox(names =>
      names.length > 1
        ? { success: true, wrote: names.filter(n => n !== "renamed") }
        : { success: false, stdout: "No matching skills found" },
    );

    await installGlobalSkills({
      sandbox,
      globalSkillRefs: [REF_API, ref("renamed"), REF_WORKSPACE],
    });

    expect(installs().map(namesIn)).toEqual([
      ["recoup-api", "renamed", "artist-workspace"],
      ["renamed"],
    ]);
    expect(loggedErrors()).toEqual([
      "Failed to install global skill renamed from recoupable/skills: No matching skills found",
    ]);
  });

  it("only trusts skills written by this command, not ones already on disk", async () => {
    await installGlobalSkills({ sandbox, globalSkillRefs: [REF_API, REF_WORKSPACE] });

    const [install, check] = exec.mock.calls.map(c => c[0] as string);
    const marker = install.match(/^touch (\S+) && /)?.[1];
    expect(marker).toBeTruthy();
    expect(check).toContain(`-cnewer ${marker}`);
    expect(check).toContain("find '/home/agent/.agents/skills'");
  });

  it("installs one by one when the disk check fails", async () => {
    exec.mockImplementation(async (command: string) =>
      reply({ success: command.includes("npx skills add") }),
    );
    await installGlobalSkills({ sandbox, globalSkillRefs: [REF_API, REF_WORKSPACE] });
    expect(installs().map(namesIn).slice(1)).toEqual([["recoup-api"], ["artist-workspace"]]);
  });

  it("falls back to one by one when the grouped command fails, and never throws", async () => {
    mockSandbox(names =>
      names.includes("recoup-api")
        ? { success: false, stderr: "package not found" }
        : { success: true },
    );

    await expect(
      installGlobalSkills({ sandbox, globalSkillRefs: [REF_API, REF_WORKSPACE] }),
    ).resolves.toBeUndefined();

    expect(installs().map(namesIn)).toEqual([
      ["recoup-api", "artist-workspace"],
      ["recoup-api"],
      ["artist-workspace"],
    ]);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("package not found"));
    expect(loggedErrors()).toEqual([
      "Failed to install global skill recoup-api from recoupable/skills: package not found",
    ]);
  });

  it.each([
    "Could not resolve host: github.com",
    "Failed to connect to github.com port 443 after 3 ms: Couldn't connect to server",
  ])("skips individual retries when the host is unreachable: %s", async message => {
    mockSandbox((_names, command) =>
      command.includes("recoupable/skills")
        ? { success: false, stdout: message }
        : { success: true },
    );
    await installGlobalSkills({
      sandbox,
      globalSkillRefs: [REF_API, REF_WORKSPACE, ref("other-skill", "acme/two")],
    });

    // One more grouped try covers a momentary blip, then the next source still runs.
    expect(installs().map(namesIn)).toEqual([
      ["recoup-api", "artist-workspace"],
      ["recoup-api", "artist-workspace"],
      ["other-skill"],
    ]);
    expect(loggedErrors()).toHaveLength(2);
    expect(loggedErrors()[0]).toContain("recoup-api");
    expect(loggedErrors()[1]).toContain("artist-workspace");
  });

  it("recovers when only the first grouped try cannot reach the host", async () => {
    let tries = 0;
    mockSandbox(() =>
      ++tries === 1 ? { success: false, stdout: "Could not resolve host" } : { success: true },
    );
    await installGlobalSkills({ sandbox, globalSkillRefs: [REF_API, REF_WORKSPACE] });

    expect(installs()).toHaveLength(2);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  describe("total time limit", () => {
    /** Every `npx skills add` hangs until its own timeout, like a silent download host. */
    function hangInstalls() {
      vi.useFakeTimers();
      exec.mockImplementation(async (command: string, _cwd: string, timeoutMs: number) => {
        if (!command.includes("npx skills add")) return reply({ success: true });
        await new Promise(resolve => setTimeout(resolve, timeoutMs));
        const stderr = `Command timed out after ${timeoutMs}ms`;
        return reply({ success: false, exitCode: null, stderr });
      });
    }

    it("stops after 90 s in total when the host hangs, without individual retries", async () => {
      hangInstalls();
      const names = ["a", "b", "c", "d", "e", "f", "g"];
      const startedAt = Date.now();
      const done = installGlobalSkills({
        sandbox,
        globalSkillRefs: [...names.map(n => ref(n)), ref("other-skill", "acme/two")],
      });
      await vi.runAllTimersAsync();
      await done;

      expect(Date.now() - startedAt).toBe(90_000);
      expect(installs()).toHaveLength(1);
      expect(loggedErrors()).toHaveLength(8);
      for (const name of [...names, "other-skill"]) {
        expect(loggedErrors().some(line => line.includes(`global skill ${name} from`))).toBe(true);
      }
    });

    it("counts one-by-one retries against the same limit", async () => {
      vi.useFakeTimers();
      exec.mockImplementation(async (_command: string, _cwd: string, timeoutMs: number) => {
        const took = Math.min(40_000, timeoutMs);
        await new Promise(resolve => setTimeout(resolve, took));
        return reply({ success: false, stderr: "early EOF" });
      });
      const startedAt = Date.now();
      const done = installGlobalSkills({
        sandbox,
        globalSkillRefs: [ref("a"), ref("b"), ref("c"), ref("d")],
      });
      await vi.runAllTimersAsync();
      await done;

      expect(Date.now() - startedAt).toBe(90_000);
      expect(exec.mock.calls.map(c => c[2])).toEqual([90_000, 50_000, 10_000]);
      expect(loggedErrors()).toHaveLength(4);
    });
  });
});
