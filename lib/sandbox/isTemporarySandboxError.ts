import { isMissingSandboxFileError } from "@/lib/sandbox/isMissingSandboxFileError";

/**
 * True when a failed sandbox request may succeed if tried again: throttling,
 * a server error, or a connection or stream that broke. False for a missing
 * file and for requests the API rejected outright (other 4xx).
 *
 * @param error - The value a `Sandbox` file method rejected with.
 */
export function isTemporarySandboxError(error: unknown): boolean {
  if (isMissingSandboxFileError(error)) return false;
  const status = (error as { response?: { status?: number } } | undefined)?.response?.status;
  if (typeof status !== "number") return true;
  return status < 400 || status === 408 || status === 429 || status >= 500;
}
