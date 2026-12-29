const recovery = {
  denied: "reconnect",
  stale: "rediscover",
  invalid: "narrow",
  conflict: "never",
  unavailable: "backoff",
  unknown: "reconcile",
  canceled: "reconcile",
  program_failed: "narrow",
} as const;

/** Only enumerated outcomes cross the untrusted guest and MCP boundaries. */
export class CodeModeError extends Error {
  constructor(readonly code: keyof typeof recovery) {
    super(code);
  }

  get detail() {
    return { code: this.code, retry: recovery[this.code] };
  }
}
