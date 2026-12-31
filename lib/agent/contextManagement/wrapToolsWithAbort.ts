import type { ToolSet } from "ai";
import { raceToolExecution } from "@/lib/agent/contextManagement/raceToolExecution";
import { wrapToolAsyncIterable } from "@/lib/agent/contextManagement/wrapToolAsyncIterable";

export class ToolAbortedError extends Error {
  readonly name = "ToolAbortedError" as const;
  constructor(toolName: string) {
    super(`Tool "${toolName}" aborted by user stop signal`);
  }
}

/**
 * Races every tool's `execute` against `signal`. On abort, even tools that
 * ignore their own abortSignal reject with {@link ToolAbortedError} so
 * `streamText` can move on instead of hanging the agent loop.
 *
 * `execute` must stay synchronous: the AI SDK only streams a generator tool
 * (`task`) when the generator itself is returned, not a promise of one.
 */
export function wrapToolsWithAbort<T extends ToolSet>(tools: T, signal: AbortSignal): T {
  const wrapped: Record<string, T[keyof T]> = {};
  for (const [name, tool] of Object.entries(tools) as Array<[string, T[keyof T]]>) {
    const execute = (tool as { execute?: unknown }).execute;
    if (typeof execute !== "function") {
      wrapped[name] = tool;
      continue;
    }
    const originalExecute = execute.bind(tool) as (input: unknown, options: unknown) => unknown;
    const createAbortError = () => new ToolAbortedError(name);
    wrapped[name] = {
      ...tool,
      execute: (input: unknown, options: unknown) => {
        if (signal.aborted) return Promise.reject(createAbortError());
        try {
          const result = originalExecute(input, options);
          return result !== null && typeof result === "object" && Symbol.asyncIterator in result
            ? wrapToolAsyncIterable(result as AsyncIterable<unknown>, signal, createAbortError)
            : raceToolExecution(result, signal, createAbortError);
        } catch (error) {
          return Promise.reject(error);
        }
      },
    } as T[keyof T];
  }
  return wrapped as unknown as T;
}
