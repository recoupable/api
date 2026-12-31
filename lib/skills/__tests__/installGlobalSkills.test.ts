import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** Fake sandbox: a grouped command also prints a line and a path for every skill it wrote. */
function mockSandbox(install: (names: string[], command: string) => Reply & { wrote?: string[] }) {
  exec.mockImplementation(async (command: string) => {
    const names = namesIn(command);
    const { wrote = names, ...result } = install(names, command);
    if (!result.success || !command.includes(" && find ")) return reply(result);
    const tag = command.match(/-exec echo (\S+)/)?.[1];
    const files = wrote.flatMap(name => [
      `\u001b[90m│\u001b[39m    \u001b[32m✓\u001b[39m ${name} \u001b[2m(copied)\u001b[22m`,
      `${tag} /home/agent/.agents/skills/${name}/SKILL.md`,
    ]);
    return reply({ ...result, stdout: ["Installation complete", ...files].join("\n") });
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

  it("only counts skills written by this command, using a marker no other install shares", async () => {
    await installGlobalSkills({ sandbox, globalSkillRefs: [REF_API, REF_WORKSPACE] });

    // One command owns the marker from creation to removal, so an overlapping
    // install in the same sandbox can neither move it nor delete it.
    expect(exec).toHaveBeenCalledTimes(1);
    const command = exec.mock.calls[0][0] as string;
    expect(command).toMatch(
      /^marker=\$\(mktemp \S+X{6}\) && trap 'rm -f "\$marker"' EXIT && HOME=/,
    );
    expect(command).toMatch(
      /&& find '\/home\/agent\/\.agents\/skills' .* -cnewer "\$marker" -exec echo /,
    );
  });

  it("installs one by one when the CLI's report is not in the expected form", async () => {
    exec.mockImplementation(async (command: string) => {
      const tag = command.match(/-exec echo (\S+)/)?.[1];
      const lines = namesIn(command).flatMap(name => [
        `Copied ${name}`,
        `${tag} /home/agent/.agents/skills/${name}/SKILL.md`,
      ]);
      return reply({ success: true, stdout: lines.join("\n") });
    });

    await installGlobalSkills({ sandbox, globalSkillRefs: [REF_API, REF_WORKSPACE] });

    expect(installs().map(namesIn)).toEqual([
      ["recoup-api", "artist-workspace"],
      ["recoup-api"],
      ["artist-workspace"],
    ]);
  });

  describe("in a real shell", () => {
    let home: string;
    const inHome = (...parts: string[]) => join(home, ...parts);

    /** Puts a stand-in for a program first on the PATH the commands run with. */
    const writeProgram = (name: string, script: string) =>
      writeFileSync(inHome("bin", name), `#!/bin/bash\n${script}\n`, { mode: 0o755 });

    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), "global-skills-"));
      mkdirSync(inHome("bin"));
      // Creates markers in the test's own folder, where leftovers can be counted.
      writeProgram("mktemp", 'exec /usr/bin/mktemp "$HOME/marker.XXXXXX"');
      vi.mocked(resolveSandboxHomeDirectory).mockResolvedValue(home);
      exec.mockImplementation(async (command: string) => {
        const { status, stdout, stderr } = spawnSync("bash", ["-c", command], {
          cwd: home,
          env: { ...process.env, HOME: home, PATH: `${inHome("bin")}:${process.env.PATH}` },
          encoding: "utf8",
        });
        return reply({ success: status === 0, exitCode: status, stdout, stderr });
      });
    });

    afterEach(() => rmSync(home, { recursive: true, force: true }));

    it("retries a skill whose only copy on disk is from an earlier install", async () => {
      mkdirSync(inHome(".agents/skills/old"), { recursive: true });
      writeFileSync(inHome(".agents/skills/old/SKILL.md"), "from an earlier install");
      // Installs only "fresh" but reports both, so the disk check has to catch it. The
      // pause keeps the write later than the marker on filesystems with coarse timestamps.
      writeProgram(
        "npx",
        `case "$*" in *"--skill fresh"*) ;; *) echo "No matching skills found"; exit 1 ;; esac
sleep 0.1
mkdir -p "$HOME/.agents/skills/fresh" && echo new > "$HOME/.agents/skills/fresh/SKILL.md"
echo "✓ fresh (copied)"; echo "✓ old (copied)"`,
      );

      await installGlobalSkills({ sandbox, globalSkillRefs: [ref("old"), ref("fresh")] });

      expect(installs().map(namesIn)).toEqual([["old", "fresh"], ["old"]]);
      expect(loggedErrors()).toEqual([
        expect.stringContaining("Failed to install global skill old from recoupable/skills"),
      ]);
    });

    it("retries a skill that only another source wrote during the install", async () => {
      // Grouped, the CLI skips "shared" without saying so, and an overlapping install
      // writes that name from another source. Alone, our own source has it.
      writeProgram(
        "npx",
        `write() { mkdir -p "$HOME/.agents/skills/$1" && echo "$2" > "$HOME/.agents/skills/$1/SKILL.md"; }
sleep 0.1
case "$*" in
  *"--skill fresh"*) write fresh ours; echo "✓ fresh (copied)"; write shared theirs ;;
  *) write shared ours; echo "✓ shared (copied)" ;;
esac`,
      );

      await installGlobalSkills({ sandbox, globalSkillRefs: [ref("fresh"), ref("shared")] });

      expect(installs().map(namesIn)).toEqual([["fresh", "shared"], ["shared"]]);
      expect(readFileSync(inHome(".agents/skills/shared/SKILL.md"), "utf8")).toBe("ours\n");
    });

    it("does not count a path the CLI only prints", async () => {
      // Claims both skills, in every shape our own check could be confused by, but
      // writes one. Alone, the skipped skill fails.
      writeProgram(
        "npx",
        `case "$*" in *"--skill fresh"*) ;; *) echo "No matching skills found"; exit 1 ;; esac
sleep 0.1
mkdir -p "$HOME/.agents/skills/fresh" && echo new > "$HOME/.agents/skills/fresh/SKILL.md"
for name in fresh skipped; do
  echo "✓ $name (copied)"
  echo "$HOME/.agents/skills/$name/SKILL.md"
  echo "found $HOME/.agents/skills/$name/SKILL.md"
  echo "Installed $name to $HOME/.agents/skills/$name/SKILL.md"
done
printf "%s" "$HOME/.agents/skills/skipped/SKILL.md"`,
      );

      await installGlobalSkills({ sandbox, globalSkillRefs: [ref("fresh"), ref("skipped")] });

      expect(installs().map(namesIn)).toEqual([["fresh", "skipped"], ["skipped"]]);
      expect(loggedErrors()).toEqual([
        expect.stringContaining("Failed to install global skill skipped from recoupable/skills"),
      ]);
    });

    it.each([
      ["the install and check succeed", 'mkdir -p "$HOME/.agents/skills"', 0],
      ["the install fails", "exit 1", 1],
      ["the disk check fails", "exit 0", 1], // No skills folder, so `find` fails.
    ])("removes its marker when %s", async (_case, npx, groupExitCode) => {
      writeProgram("npx", `ls "$HOME"/marker.* >> "$HOME/seen"; ${npx}`);

      await installGlobalSkills({ sandbox, globalSkillRefs: [ref("a"), ref("b")] });

      expect((await exec.mock.results[0].value).exitCode).toBe(groupExitCode);
      expect(readFileSync(inHome("seen"), "utf8")).toContain("marker."); // It did exist.
      expect(readdirSync(home).filter(name => name.startsWith("marker."))).toEqual([]);
    });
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
