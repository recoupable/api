import type { Sandbox } from "@/lib/sandbox/interface";
import { findSkillFile } from "@/lib/skills/findSkillFile";

/**
 * Most sandbox calls in flight at once. Covers the default skill set in one
 * pass while keeping the load on the sandbox bounded for larger sets.
 */
const MAX_PARALLEL_SKILLS = 8;

export type LoadedSkillFile = { skillDir: string; skillFile: string; content: string };

/**
 * Locate and read the skill file in each directory, a few at a time.
 * Results line up with `skillDirs`; a directory without a readable skill
 * file yields `null`.
 *
 * @param sandbox - Connected sandbox for file ops.
 * @param skillDirs - Absolute paths of candidate skill directories.
 */
export async function loadSkillFiles(
  sandbox: Sandbox,
  skillDirs: string[],
): Promise<(LoadedSkillFile | null)[]> {
  const loaded: (LoadedSkillFile | null)[] = skillDirs.map(() => null);
  let next = 0;

  const worker = async () => {
    while (next < skillDirs.length) {
      const index = next++;
      const skillDir = skillDirs[index]!;
      const skillFile = await findSkillFile(sandbox, skillDir);
      if (!skillFile) continue;
      try {
        loaded[index] = {
          skillDir,
          skillFile,
          content: await sandbox.readFile(skillFile, "utf-8"),
        };
      } catch {
        // unreadable skill file: leave as null
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(MAX_PARALLEL_SKILLS, skillDirs.length) }, worker),
  );
  return loaded;
}
