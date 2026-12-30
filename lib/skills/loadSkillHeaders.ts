import type { Sandbox } from "@/lib/sandbox/interface";
import type { SandboxRetry } from "@/lib/sandbox/createSandboxRetry";
import { isMissingSandboxFileError } from "@/lib/sandbox/isMissingSandboxFileError";
import { isTemporarySandboxError } from "@/lib/sandbox/isTemporarySandboxError";
import { findSkillFile } from "@/lib/skills/findSkillFile";
import { parseSkillFrontmatter } from "@/lib/skills/parseSkillFrontmatter";
import type { SkillFrontmatter } from "@/lib/skills/skillTypes";

/**
 * Most skills loaded at once, which also bounds the file content held in memory.
 * Kept low because the sandbox API's limit on parallel requests is not published.
 */
const MAX_PARALLEL_SKILLS = 2;

export type SkillHeader = { skillDir: string; skillFile: string; frontmatter: SkillFrontmatter };

/**
 * Read the header of the skill file in each directory, two at a time.
 * Results line up with `skillDirs`; a directory without a valid skill file
 * yields `null`.
 *
 * If the sandbox refuses a request, the rest are loaded one at a time after
 * the wait it asks for, so a refusal is never mistaken for "no skill here".
 * A skill that still cannot be read is logged.
 *
 * @param sandbox - Connected sandbox for file ops.
 * @param skillDirs - Absolute paths of candidate skill directories.
 * @param retry - Shared wait limit for this lookup.
 */
export async function loadSkillHeaders(
  sandbox: Sandbox,
  skillDirs: string[],
  retry: SandboxRetry,
): Promise<(SkillHeader | null)[]> {
  const loaded: (SkillHeader | null)[] = skillDirs.map(() => null);
  const unfinished = new Set(skillDirs.keys());
  let next = 0;
  let refused = false;

  const finish = (index: number, header: SkillHeader | null) => {
    loaded[index] = header;
    unfinished.delete(index);
  };
  const giveUp = (index: number, error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`[discoverSkills] Could not read the skill in ${skillDirs[index]}: ${reason}`);
    finish(index, null);
  };

  const worker = async () => {
    while (!refused && next < skillDirs.length) {
      const index = next++;
      const sentAt = Date.now();
      try {
        finish(index, await readHeader(sandbox, skillDirs[index]!));
      } catch (error) {
        if (isTemporarySandboxError(error)) {
          refused = true;
          retry.recordFailure(error, sentAt);
        } else {
          giveUp(index, error);
        }
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(MAX_PARALLEL_SKILLS, skillDirs.length) }, worker),
  );

  for (const index of [...unfinished].sort((a, b) => a - b)) {
    try {
      finish(index, await retry.run(() => readHeader(sandbox, skillDirs[index]!)));
    } catch (error) {
      giveUp(index, error);
    }
  }
  return loaded;
}

async function readHeader(sandbox: Sandbox, skillDir: string): Promise<SkillHeader | null> {
  const skillFile = await findSkillFile(sandbox, skillDir);
  if (!skillFile) return null;
  let content: string;
  try {
    content = await sandbox.readFile(skillFile, "utf-8");
  } catch (error) {
    if (isMissingSandboxFileError(error)) return null;
    throw error;
  }
  const parsed = parseSkillFrontmatter(content);
  if (!parsed.success) return null;
  // Substrings keep the whole file alive in V8; copying frees it.
  return { skillDir, skillFile, frontmatter: JSON.parse(JSON.stringify(parsed.data)) };
}
