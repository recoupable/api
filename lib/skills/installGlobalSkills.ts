import * as path from "path";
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
const DISK_CHECK_TIMEOUT_MS = 5_000;
const INSTALL_MARKER = "/tmp/recoup-skills-install";
const HOST_UNREACHABLE =
  /Could not resolve host|Failed to connect to|Couldn't connect to server|Connection (refused|timed out)/i;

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
 * The CLI exits 0 and says nothing when only some names are unknown, so the
 * disk is checked afterwards and any skill the command did not write is
 * installed on its own. Best-effort: a failed skill is logged and never blocks
 * the others, unless its host is unreachable or the total time limit is spent.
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

  const run = async (command: string, maxMs = Infinity): Promise<ExecResult> => {
    const timeoutMs = Math.min(maxMs, deadline - Date.now());
    if (timeoutMs > 0) return sandbox.exec(command, sandbox.workingDirectory, timeoutMs);
    const stderr = `Skipped: the ${GLOBAL_SKILLS_INSTALL_TIMEOUT_MS / 1000}s install limit was reached`;
    return { success: false, exitCode: null, stdout: "", stderr, truncated: false };
  };

  // The marker dates the command: a folder left by an earlier install, or by
  // another source with the same skill name, does not count as installed.
  const findNewlyInstalled = async (): Promise<Set<string>> => {
    const directory = shellEscape(getGlobalSkillsDirectory(homeDirectory));
    const result = await run(
      `find ${directory} -mindepth 2 -maxdepth 2 -iname skill.md -cnewer ${INSTALL_MARKER} && rm -f ${INSTALL_MARKER}`,
      DISK_CHECK_TIMEOUT_MS,
    );
    const files = result.success ? result.stdout.split("\n") : [];
    return new Set(files.map(file => path.posix.basename(path.posix.dirname(file.trim()))));
  };

  for (const group of groupGlobalSkillRefs(refs)) {
    let missing = group;

    if (group.length > 1) {
      const command = `touch ${INSTALL_MARKER} && ${buildSkillsAddCommand(homeDirectory, group)}`;
      let result = await run(command);
      // One more try covers a momentary blip; after that, retrying skill by
      // skill would only repeat the same failure.
      if (isHostUnreachable(result)) result = await run(command);
      if (isHostUnreachable(result)) {
        group.forEach(ref => logFailure(ref, result));
        continue;
      }

      if (result.success) {
        const installed = await findNewlyInstalled();
        missing = group.filter(ref => !installed.has(ref.skillName));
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
