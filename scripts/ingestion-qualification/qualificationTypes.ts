/** Inputs supplied by the pinned preview and its two ordinary test accounts. */
export interface QualificationOptions {
  state: "ready" | "held";
  recoveryJob?: string;
  deployment: string;
  commit: string;
  organization: string;
  query: { organization_id: string };
  key: string;
  outsider: string;
  http(input: {
    key: string;
    statuses: number[];
    body?: unknown;
    params?: Record<string, string | number>;
  }): Promise<{ body: unknown }>;
  readMcp(args: Record<string, string | number>): Promise<unknown>;
  expectDenied(args: Record<string, string | number>): Promise<void>;
  expectUnavailable(args: Record<string, string | number>): Promise<void>;
}
