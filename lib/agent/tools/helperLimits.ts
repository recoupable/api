/**
 * Off until helper usage is charged: `handleChatCredits` only sees the parent
 * agent's usage, so a working helper would spend money no account is billed for.
 * While off, a `task` call returns a normal "not available" result.
 */
export const HELPERS_ENABLED: boolean = false;

/** Hard limits for `task` helpers. Going over one returns a tool result, never an error. */
export const HELPER_LIMITS = {
  /** Helpers started from one parent model response, which all run at the same time. */
  atOnce: 2,
  /** `task` calls since the last user message, including refused ones. */
  perTurn: 4,
  steps: 30,
  toolCallsPerStep: 8,
  outputTokensPerCall: 16_000,
  /** No new model call starts once a helper has used this many input + output tokens. */
  tokens: 500_000,
  instructionChars: 50_000,
  toolOutputChars: 50_000,
  toolOutputCharsTotal: 200_000,
  helperMs: 5 * 60_000,
  /** Measured from the start of the durable step, which Vercel kills at 800 s (chat#1918). */
  stepMs: 10 * 60_000,
} as const;
