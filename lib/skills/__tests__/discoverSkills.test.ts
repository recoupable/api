import { describe, it, expect, vi, beforeEach } from "vitest";
import { discoverSkills } from "@/lib/skills/discoverSkills";

function makeStat(isDir: boolean) {
  return { isDirectory: () => isDir, isFile: () => !isDir, size: 0, mtimeMs: 0 };
}

function makeDirent(name: string, isDir: boolean) {
  return {
    name,
    isDirectory: () => isDir,
    isFile: () => !isDir,
    isSymbolicLink: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isFIFO: () => false,
    isSocket: () => false,
  };
}

function frontmatter(name: string, description: string, extra = "") {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nBody for ${name}`;
}

function makeSandbox() {
  const files = new Map<string, string>();
  return {
    files,
    workingDirectory: "/sandbox/mono",
    stat: vi.fn(async (path: string) => {
      if (path.endsWith("/skills")) return makeStat(true);
      if (path.startsWith("/sandbox/mono/skills/") && !path.endsWith(".md")) return makeStat(true);
      throw new Error(`ENOENT: ${path}`);
    }),
    readdir: vi.fn(),
    access: vi.fn(async (path: string) => {
      if (!files.has(path)) throw new Error(`ENOENT: ${path}`);
    }),
    readFile: vi.fn(async (path: string) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`ENOENT: ${path}`);
      return content;
    }),
  };
}

beforeEach(() => vi.clearAllMocks());

describe("discoverSkills", () => {
  it("discovers a single skill with name + description + path", async () => {
    const sb = makeSandbox();
    sb.readdir.mockResolvedValue([makeDirent("commit", true)]);
    sb.files.set("/sandbox/mono/skills/commit/SKILL.md", frontmatter("commit", "Make a commit"));
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({
      name: "commit",
      description: "Make a commit",
      path: "/sandbox/mono/skills/commit",
      filename: "SKILL.md",
    });
  });

  it("falls back to lowercase skill.md when SKILL.md is missing", async () => {
    const sb = makeSandbox();
    sb.readdir.mockResolvedValue([makeDirent("lowercase", true)]);
    sb.files.set("/sandbox/mono/skills/lowercase/skill.md", frontmatter("lowercase", "lc"));
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    expect(skills).toHaveLength(1);
    expect(skills[0]?.filename).toBe("skill.md");
  });

  it("returns [] when the directory does not exist", async () => {
    const sb = makeSandbox();
    sb.stat.mockRejectedValue(new Error("ENOENT"));
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    expect(skills).toEqual([]);
  });

  it("skips entries that aren't directories", async () => {
    const sb = makeSandbox();
    sb.readdir.mockResolvedValue([makeDirent("README.md", false), makeDirent("good", true)]);
    sb.files.set("/sandbox/mono/skills/good/SKILL.md", frontmatter("good", "yes"));
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe("good");
  });

  it("skips subdirs without SKILL.md / skill.md", async () => {
    const sb = makeSandbox();
    sb.readdir.mockResolvedValue([makeDirent("empty", true), makeDirent("real", true)]);
    sb.files.set("/sandbox/mono/skills/real/SKILL.md", frontmatter("real", "yes"));
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe("real");
  });

  it("skips skills with invalid frontmatter (missing required fields)", async () => {
    const sb = makeSandbox();
    sb.readdir.mockResolvedValue([makeDirent("broken", true), makeDirent("ok", true)]);
    sb.files.set("/sandbox/mono/skills/broken/SKILL.md", "---\nname: broken\n---\nno desc");
    sb.files.set("/sandbox/mono/skills/ok/SKILL.md", frontmatter("ok", "yes"));
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe("ok");
  });

  it("skips skills whose names shadow built-in commands (model / resume / new)", async () => {
    const sb = makeSandbox();
    sb.readdir.mockResolvedValue([
      makeDirent("model", true),
      makeDirent("resume", true),
      makeDirent("new", true),
      makeDirent("kept", true),
    ]);
    for (const name of ["model", "resume", "new", "kept"]) {
      sb.files.set(`/sandbox/mono/skills/${name}/SKILL.md`, frontmatter(name, "x"));
    }
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    expect(skills.map(s => s.name)).toEqual(["kept"]);
  });

  it("dedupes by name across multiple directories (first wins, case-insensitive)", async () => {
    const sb = makeSandbox();
    sb.readdir.mockImplementation(async (dir: string) => {
      if (dir === "/sandbox/mono/skills") return [makeDirent("Foo", true)] as never;
      if (dir === "/global/.skills") return [makeDirent("foo", true)] as never;
      return [];
    });
    sb.files.set("/sandbox/mono/skills/Foo/SKILL.md", frontmatter("Foo", "project"));
    sb.files.set("/global/.skills/foo/SKILL.md", frontmatter("foo", "global"));
    sb.stat.mockImplementation(async (p: string) => {
      if (p === "/sandbox/mono/skills" || p === "/global/.skills") return makeStat(true);
      throw new Error("ENOENT");
    });
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills", "/global/.skills"]);
    expect(skills).toHaveLength(1);
    expect(skills[0]?.description).toBe("project"); // first dir wins
  });

  it("populates options from frontmatter (camelCase + split lists)", async () => {
    const sb = makeSandbox();
    sb.readdir.mockResolvedValue([makeDirent("scoped", true)]);
    sb.files.set(
      "/sandbox/mono/skills/scoped/SKILL.md",
      frontmatter(
        "scoped",
        "limited",
        "allowed-tools: bash, read\ndisable-model-invocation: true\n",
      ),
    );
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    expect(skills[0]?.options).toEqual({
      disableModelInvocation: true,
      allowedTools: ["bash", "read"],
    });
  });

  it("loads skills in parallel, never more than eight at a time, and keeps directory order", async () => {
    const sb = makeSandbox();
    const names = Array.from({ length: 20 }, (_, i) => `skill-${i}`);
    sb.readdir.mockResolvedValue(names.map(name => makeDirent(name, true)));
    for (const name of names) {
      sb.files.set(`/sandbox/mono/skills/${name}/SKILL.md`, frontmatter(name, "x"));
    }
    let active = 0;
    let peak = 0;
    const read = sb.readFile.getMockImplementation()!;
    sb.readFile.mockImplementation(async (path: string) => {
      peak = Math.max(peak, ++active);
      // Later skills answer first, so completion order is not directory order.
      const index = Number(path.match(/skill-(\d+)/)![1]);
      await new Promise(resolve => setTimeout(resolve, (20 - index) % 5));
      active--;
      return read(path);
    });
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    expect(skills.map(s => s.name)).toEqual(names);
    expect(peak).toBe(8);
  });

  it("keeps the first duplicate and the warning order when later skills answer first", async () => {
    const sb = makeSandbox();
    const folders = ["a-model", "b-first", "c-second", "d-new"];
    sb.readdir.mockResolvedValue(folders.map(name => makeDirent(name, true)));
    const contents = [
      frontmatter("model", "x"),
      frontmatter("Same", "first"),
      frontmatter("same", "second"),
      frontmatter("new", "x"),
    ];
    folders.forEach((name, i) =>
      sb.files.set(`/sandbox/mono/skills/${name}/SKILL.md`, contents[i]!),
    );
    const read = sb.readFile.getMockImplementation()!;
    sb.readFile.mockImplementation(async (path: string) => {
      const index = folders.findIndex(name => path.includes(`/${name}/`));
      await new Promise(resolve => setTimeout(resolve, (4 - index) * 3));
      return read(path);
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    const warnings = warn.mock.calls.map(([message]) => message);
    warn.mockRestore();
    expect(skills.map(s => s.description)).toEqual(["first"]);
    expect(warnings).toEqual([
      '[discoverSkills] Skipping "model" in /sandbox/mono/skills/a-model — name shadows built-in /model',
      '[discoverSkills] Skipping "new" in /sandbox/mono/skills/d-new — name shadows built-in /new',
    ]);
  });

  it("skips an unreadable skill without losing the others", async () => {
    const sb = makeSandbox();
    sb.readdir.mockResolvedValue(["a", "gone", "c"].map(name => makeDirent(name, true)));
    for (const name of ["a", "gone", "c"]) {
      sb.files.set(`/sandbox/mono/skills/${name}/SKILL.md`, frontmatter(name, "x"));
    }
    const read = sb.readFile.getMockImplementation()!;
    sb.readFile.mockImplementation(async (path: string) => {
      if (path.includes("/gone/")) throw new Error("Failed to read file");
      return read(path);
    });
    const skills = await discoverSkills(sb as never, ["/sandbox/mono/skills"]);
    expect(skills.map(s => s.name)).toEqual(["a", "c"]);
  });
});
