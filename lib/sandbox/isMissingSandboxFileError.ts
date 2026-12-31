/**
 * True only when the sandbox answered that a path is not there. `access`,
 * `stat` and `readdir` report ENOENT; `readFile` has its own message for a 404.
 * Throttling, server errors and broken connections are not "missing".
 *
 * @param error - The value a `Sandbox` file method rejected with.
 */
export function isMissingSandboxFileError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.startsWith("ENOENT") || error.message.startsWith("Failed to read file"))
  );
}
