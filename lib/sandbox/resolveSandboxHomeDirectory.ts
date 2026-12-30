import type { Sandbox } from "@/lib/sandbox/interface";

const DEFAULT_HOME_DIRECTORY = "/root";
const HOME_RESOLUTION_TIMEOUT_MS = 5_000;
/** The sandbox client may already have waited a long time; do not add to that. */
const HOME_RETRY_WINDOW_MS = 30_000;

/**
 * Probes the sandbox's `$HOME` directory by running `printf %s "$HOME"`.
 * Falls back to `/root` (the convention for the open-agents base
 * snapshot) when the probe fails or returns an empty value.
 *
 * @param sandbox - The connected sandbox handle.
 * @param retryDelaysMs - Waits before trying again when the probe could not
 *   run at all (throttled, timed out). `exec` does not pass on `Retry-After`,
 *   so the caller chooses the spacing. Defaults to no retries.
 * @returns The trimmed `$HOME` path, or `/root` as a fallback.
 */
export async function resolveSandboxHomeDirectory(
  sandbox: Sandbox,
  retryDelaysMs: readonly number[] = [],
): Promise<string> {
  const probe = () =>
    sandbox.exec('printf %s "$HOME"', sandbox.workingDirectory, HOME_RESOLUTION_TIMEOUT_MS);

  const startedAt = Date.now();
  let result = await probe();
  for (const delayMs of retryDelaysMs) {
    if (result.exitCode !== null || Date.now() - startedAt >= HOME_RETRY_WINDOW_MS) break;
    await new Promise(resolve => setTimeout(resolve, delayMs));
    result = await probe();
  }
  if (result.exitCode === null) {
    console.error(
      `[resolveSandboxHomeDirectory] Could not read $HOME; using ${DEFAULT_HOME_DIRECTORY}: ${result.stderr}`,
    );
  }
  const homeDirectory = result.success ? result.stdout.trim() : "";
  return homeDirectory || DEFAULT_HOME_DIRECTORY;
}
