/**
 * Off until usage accounting and hosted behaviour have been reviewed. Turning
 * helpers on is a separate decision.
 * While off, the model is not offered `task`, and a direct call is refused.
 */
export const HELPERS_ENABLED: boolean = false;

/**
 * Hard limits for `task` helpers. Going over one returns a tool result, never an error.
 * "Chars" are JavaScript string length (UTF-16 units): an emoji is 2, and a unit is at
 * most 3 UTF-8 bytes. Tool output is measured as JSON.
 */
export const HELPER_LIMITS = {
  /** Helpers started from one parent model response, which all run at the same time. */
  atOnce: 2,
  /** `task` calls since the last user message, including refused ones. */
  perTurn: 4,
  steps: 30,
  toolCallsPerStep: 8,
  /** No new model call starts once a helper has asked for this many tool calls, run or not. */
  toolCallsAsked: 480,
  outputTokensPerCall: 16_000,
  /** No new model call starts once a helper has used this many input + output tokens. */
  tokens: 500_000,
  /** `task` and `instructions` together. */
  requestChars: 50_000,
  toolOutputChars: 50_000,
  /** Excludes the small fixed notes for shortened, dropped and refused calls. */
  toolOutputCharsTotal: 200_000,
  helperMs: 5 * 60_000,
  /** Measured from the start of the durable step, which Vercel kills at 800 s (chat#1918). */
  stepMs: 10 * 60_000,
} as const;
