import { randomUUID } from "crypto";
import * as path from "path";
import { stripVTControlCharacters } from "util";
import { resolveSandboxHomeDirectory } from "@/lib/sandbox/resolveSandboxHomeDirectory";
import { shellEscape } from "@/lib/sandbox/shellEscape";
import { buildSkillsAddCommand } from "@/lib/skills/buildSkillsAddCommand";
import { getGlobalSkillsDirectory } from "@/lib/skills/getGlobalSkillsDirectory";
import { globalSkillRefsSchema, type GlobalSkillRef } from "@/lib/skills/globalSkillRef";
import { groupGlobalSkillRefs } from "@/lib/skills/groupGlobalSkillRefs";
import type { ExecResult, Sandbox } from "@/lib/sandbox/interface";

/**
 * Limit for the whole install, not per command. `POST /api/chat/runs` has 120 s
 * in total, so a hanging download host must leave time to start the run.
 */
const GLOBAL_SKILLS_INSTALL_TIMEOUT_MS = 90_000;
const HOST_UNREACHABLE =
  /Could not resolve host|Failed to connect to|Couldn't connect to server|Connection (refused|timed out)/i;

/** The line the CLI prints for each skill it copied, e.g. `│    ✓ recoup-api (copied)`. */
const COPIED_SKILL = /^\W*✓ (\S+) \(copied\)$/;

const getOutput = (result: ExecResult) => result.stderr || result.stdout || "unknown error";
const isHostUnreachable = (result: ExecResult) =>
  !result.success && HOST_UNREACHABLE.test(getOutput(result));

function logFailure(ref: GlobalSkillRef, result: ExecResult) {
  console.error(
    `Failed to install global skill ${ref.skillName} from ${ref.source}: ${getOutput(result)}`,
  );
}

/**
 * Installs the supplied skill refs into the sandbox with `npx skills add`.
 * Refs are validated and deduped via `globalSkillRefsSchema` first.
 *
 * Skills from one source share one command, so the repo is downloaded once.
 * The CLI exits 0 and says nothing when only some names are unknown, so a skill
 * counts as installed only when the CLI reports copying it and the disk shows it
 * was just written. Any other skill is installed on its own. Best-effort: a failed skill is logged and never blocks the others,
 * unless its host is unreachable or the total time limit is spent.
 *
 * @param params.sandbox - The connected sandbox handle.
 * @param params.globalSkillRefs - Refs to install (defaults + user prefs).
 */
export async function installGlobalSkills(params: {
  sandbox: Sandbox;
  globalSkillRefs: GlobalSkillRef[];
}): Promise<void> {
  const { sandbox } = params;
  const refs = globalSkillRefsSchema.parse(params.globalSkillRefs);
  if (refs.length === 0) return;

  const deadline = Date.now() + GLOBAL_SKILLS_INSTALL_TIMEOUT_MS;
  const homeDirectory = await resolveSandboxHomeDirectory(sandbox);
  const skillsDirectory = getGlobalSkillsDirectory(homeDirectory);

  const run = async (command: string): Promise<ExecResult> => {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs > 0) return sandbox.exec(command, sandbox.workingDirectory, timeoutMs);
    const stderr = `Skipped: the ${GLOBAL_SKILLS_INSTALL_TIMEOUT_MS / 1000}s install limit was reached`;
    return { success: false, exitCode: null, stdout: "", stderr, truncated: false };
  };

  // Tags the paths our own disk check prints. The sandbox returns the CLI's log in
  // the same output, and a path in that log does not prove the skill was written.
  const foundTag = `found-${randomUUID()}`;

  // Installs a group, then prints each SKILL.md written since the command began.
  // The marker dates the command, so a folder left by an earlier install does not
  // count. Installs can overlap in one sandbox, so each command has its own marker
  // and removes it on exit, including when the install or the disk check fails.
  const buildInstallAndCheckCommand = (group: GlobalSkillRef[]) =>
    [
      "marker=$(mktemp /tmp/recoup-skills.XXXXXX)",
      `trap 'rm -f "$marker"' EXIT`,
      buildSkillsAddCommand(homeDirectory, group),
      "echo", // The CLI's last line may not end in a newline.
      `find ${shellEscape(skillsDirectory)} -mindepth 2 -maxdepth 2 -iname skill.md -cnewer "$marker" -exec echo ${foundTag} {} \\;`,
    ].join(" && ");

  for (const group of groupGlobalSkillRefs(refs)) {
    let missing = group;

    if (group.length > 1) {
      const command = buildInstallAndCheckCommand(group);
      let result = await run(command);
      // One more try covers a momentary blip; after that, retrying skill by
      // skill would only repeat the same failure. Only grouped commands get this
      // second try: a skill installed on its own still gets a single attempt.
      if (isHostUnreachable(result)) result = await run(command);
      if (isHostUnreachable(result)) {
        group.forEach(ref => logFailure(ref, result));
        continue;
      }

      if (result.success) {
        const lines = stripVTControlCharacters(result.stdout)
          .split("\n")
          .map(line => line.trim());
        const written = new Set(
          lines
            .filter(line => line.startsWith(`${foundTag} `))
            .map(line => path.posix.dirname(line.slice(foundTag.length + 1))),
        );
        // The disk alone is not proof: an overlapping install can write the same
        // name from another source. This line comes from our own run.
        const copied = new Set(lines.map(line => line.match(COPIED_SKILL)?.[1]));
        missing = group.filter(
          ({ skillName }) =>
            !copied.has(skillName) || !written.has(path.posix.join(skillsDirectory, skillName)),
        );
      } else {
        console.warn(
          `Grouped skill install from ${group[0].source} failed, installing one by one: ${getOutput(result)}`,
        );
      }
    }

    for (const ref of missing) {
      const result = await run(buildSkillsAddCommand(homeDirectory, [ref]));
      if (!result.success) logFailure(ref, result);
    }
  }
}
