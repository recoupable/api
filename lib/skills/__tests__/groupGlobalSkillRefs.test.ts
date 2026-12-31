import { describe, it, expect } from "vitest";
import { groupGlobalSkillRefs } from "@/lib/skills/groupGlobalSkillRefs";

const ref = (source: string, skillName: string) => ({ source, skillName });
const shape = (refs: ReturnType<typeof ref>[]) =>
  groupGlobalSkillRefs(refs).map(group => group.map(r => `${r.source}:${r.skillName}`));

describe("groupGlobalSkillRefs", () => {
  it("puts every skill from one source in one group, in order", () => {
    expect(shape([ref("o/a", "one"), ref("o/a", "two"), ref("o/a", "three")])).toEqual([
      ["o/a:one", "o/a:two", "o/a:three"],
    ]);
  });

  it("joins interleaved sources and treats source casing as the same repo", () => {
    expect(shape([ref("o/a", "one"), ref("o/b", "two"), ref("O/A", "three")])).toEqual([
      ["o/a:one", "O/A:three"],
      ["o/b:two"],
    ]);
  });

  it("keeps the later source last when two sources offer the same skill name", () => {
    // Both install into the same folder, so whichever runs last wins.
    expect(shape([ref("o/a", "one"), ref("o/b", "same"), ref("o/a", "same")])).toEqual([
      ["o/a:one"],
      ["o/b:same"],
      ["o/a:same"],
    ]);
  });

  it.each(["*", "recoup-*", "-x", "Odd_Name"])(
    "installs %s alone and never moves a skill across it",
    name => {
      expect(shape([ref("o/a", "one"), ref("o/a", name), ref("o/a", "two")])).toEqual([
        ["o/a:one"],
        [`o/a:${name}`],
        ["o/a:two"],
      ]);
    },
  );
});
