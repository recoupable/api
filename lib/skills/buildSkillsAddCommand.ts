import { shellEscape } from "@/lib/sandbox/shellEscape";
import type { GlobalSkillRef } from "@/lib/skills/globalSkillRef";

/**
 * Builds the `npx skills add` command that installs refs from one source into
 * the sandbox's global skills folder. The CLI downloads the source once,
 * however many `--skill` flags it gets.
 *
 * @param homeDirectory - The sandbox's resolved `$HOME`.
 * @param refs - One or more refs that share a source.
 * @returns A shell command with every value escaped.
 */
export function buildSkillsAddCommand(homeDirectory: string, refs: GlobalSkillRef[]): string {
  const skills = refs.map(ref => `--skill ${shellEscape(ref.skillName)}`).join(" ");
  return `HOME=${shellEscape(homeDirectory)} npx skills add ${shellEscape(refs[0].source)} ${skills} --agent amp -g -y --copy`;
}
