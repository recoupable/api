import { isMissingSandboxFileError } from "@/lib/sandbox/isMissingSandboxFileError";

/**
 * Log a failed sandbox read, unless the path is simply not there.
 *
 * Only the operation, the HTTP status and a `Retry-After` in seconds are
 * logged. Paths come from users' folder names, and error messages can quote
 * the sandbox's reply, so neither is safe to write to the logs.
 *
 * @param operation - The `Sandbox` file method that failed.
 * @param error - The value it rejected with.
 */
export function logSandboxReadFailure(
  operation: "stat" | "readdir" | "access" | "readFile",
  error: unknown,
): void {
  if (isMissingSandboxFileError(error)) return;
  const response = (error as { response?: Partial<Response> } | null | undefined)?.response;
  const status = Number.isInteger(response?.status) ? response?.status : "none";
  const retryAfter = response?.headers?.get?.("retry-after") ?? "";
  const wait = /^\d{1,6}$/.test(retryAfter) ? ` retry_after=${retryAfter}` : "";
  console.error(`[sandbox] Read failed: operation=${operation} status=${status}${wait}`);
}
