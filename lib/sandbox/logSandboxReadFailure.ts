import { isMissingSandboxFileError } from "@/lib/sandbox/isMissingSandboxFileError";

/**
 * Log a failed read of a sandbox path, unless the path is simply not there.
 * Includes `Retry-After` when the sandbox sent one, because its limits are not
 * published and this is the only record of them.
 *
 * @param path - The path that was being read or checked.
 * @param error - The value the `Sandbox` file method rejected with.
 */
export function logSandboxReadFailure(path: string, error: unknown): void {
  if (isMissingSandboxFileError(error)) return;
  const reason = error instanceof Error ? error.message : String(error);
  const headers = (error as { response?: { headers?: Headers } } | undefined)?.response?.headers;
  const retryAfter = headers?.get?.("retry-after");
  console.error(
    `[sandbox] Could not read ${path}: ${reason}${retryAfter ? ` (Retry-After: ${retryAfter})` : ""}`,
  );
}
