import type { Sandbox } from "@/lib/sandbox/interface";

const DEFAULT_HOME_DIRECTORY = "/root";
const HOME_RESOLUTION_TIMEOUT_MS = 5_000;

/**
 * Probes the sandbox's `$HOME` directory by running `printf %s "$HOME"`.
 * Falls back to `/root` (the convention for the open-agents base
 * snapshot) when the probe fails or returns an empty value. Logs when the
 * probe could not run at all, because `/root` is then only a guess.
 *
 * @param sandbox - The connected sandbox handle.
 * @returns The trimmed `$HOME` path, or `/root` as a fallback.
 */
export async function resolveSandboxHomeDirectory(sandbox: Sandbox): Promise<string> {
  const result = await sandbox.exec(
    'printf %s "$HOME"',
    sandbox.workingDirectory,
    HOME_RESOLUTION_TIMEOUT_MS,
  );
  if (result.exitCode === null) {
    // `stderr` can quote the sandbox's reply, so it stays out of the logs.
    console.error(`[sandbox] Could not read $HOME; using ${DEFAULT_HOME_DIRECTORY}`);
  }
  const homeDirectory = result.success ? result.stdout.trim() : "";
  return homeDirectory || DEFAULT_HOME_DIRECTORY;
}
