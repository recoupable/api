import * as path from "path";
import type { Sandbox } from "@/lib/sandbox/interface";
import { createSandboxRetry } from "@/lib/sandbox/createSandboxRetry";
import { isMissingSandboxFileError } from "@/lib/sandbox/isMissingSandboxFileError";
import { loadSkillHeaders } from "@/lib/skills/loadSkillHeaders";
import { frontmatterToOptions, type SkillMetadata } from "@/lib/skills/skillTypes";

/**
 * Built-in commands that skills cannot shadow. Skills with these names
 * would be unreachable via slash command, so we drop them at discovery.
 */
const BUILTIN_COMMANDS = ["model", "resume", "new"];

/**
 * Scan a list of directories for skills. Each directory is expected to
 * contain one subdirectory per skill, with a SKILL.md (or skill.md)
 * inside. Returns metadata for everything discoverable; silently skips
 * non-directories, missing files, malformed frontmatter, and names that
 * shadow built-in slash commands. Anything the sandbox refuses to answer
 * about is retried, then logged; it is not treated as missing.
 *
 * Dedupes by name (case-insensitive); first-wins across directories so
 * callers can list project skills before global skills and have project
 * shadow global.
 *
 * @param sandbox - Connected sandbox for file ops.
 * @param directories - Absolute paths to scan.
 */
export async function discoverSkills(
  sandbox: Sandbox,
  directories: string[],
): Promise<SkillMetadata[]> {
  const skills: SkillMetadata[] = [];
  const seen = new Set<string>();

  const retry = createSandboxRetry();

  for (const dir of directories) {
    let entries;
    try {
      const stat = await retry.run(() => sandbox.stat(dir));
      if (!stat.isDirectory()) continue;
      entries = await retry.run(() => sandbox.readdir(dir, { withFileTypes: true }));
    } catch (error) {
      if (!isMissingSandboxFileError(error)) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`[discoverSkills] Could not list skills in ${dir}: ${reason}`);
      }
      continue;
    }

    const skillDirs = entries
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(dir, entry.name));

    // Files load in parallel; handling them in directory order keeps
    // first-wins dedupe and warnings independent of which read finishes first.
    for (const header of await loadSkillHeaders(sandbox, skillDirs, retry)) {
      if (!header) continue;
      const { skillDir, skillFile, frontmatter } = header;

      if (BUILTIN_COMMANDS.includes(frontmatter.name.toLowerCase())) {
        console.warn(
          `[discoverSkills] Skipping "${frontmatter.name}" in ${skillDir} — name shadows built-in /${frontmatter.name}`,
        );
        continue;
      }

      const normalized = frontmatter.name.toLowerCase();
      if (seen.has(normalized)) continue;
      seen.add(normalized);

      skills.push({
        name: frontmatter.name,
        description: frontmatter.description,
        path: skillDir,
        filename: path.basename(skillFile),
        options: frontmatterToOptions(frontmatter),
      });
    }
  }

  return skills;
}
