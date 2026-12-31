import { expect, it, vi } from "vitest";
import { z } from "zod";
import { createCodeModeOperations } from "../createCodeModeOperations";
import { createReviewOperations } from "../createReviewOperations";
import { contextToolOperations } from "../../oauth/contextToolOperations";

// Exercise the real tool registrations. No provider or business operation runs during discovery.
vi.hoisted(() => {
  process.env.PRIVY_PROJECT_SECRET = "test";
  process.env.SPOTIFY_CLIENT_ID = "test";
  process.env.SPOTIFY_CLIENT_SECRET = "test";
});
vi.mock("@/lib/supabase/serverClient", () => ({ default: {} }));
vi.mock("@/lib/telegram/client", () => ({ default: {} }));
vi.mock("@/lib/apify/client", () => ({ default: {}, apifyClient: {} }));
vi.mock("@/lib/privy/client", () => ({ default: {} }));
vi.mock("@/lib/emails/client", () => ({ default: {} }));
vi.mock("@/lib/stripe/client", () => ({ default: {} }));

it("uses the actual full OAuth definitions and narrows delegated release actions", () => {
  vi.stubEnv("RECOUP_MCP_CODE_PILOT_BRIEF_PATH", "");
  try {
    const reads = createCodeModeOperations();
    expect([...reads.keys()].sort()).toEqual([
      "read_music_release_track_observations",
      "select_catalogs",
    ]);
    for (const operation of reads.values()) {
      expect(operation.effect).not.toBe("write");
      expect(operation.schema.safeParse({ account_id: "override" }).success).toBe(false);
      expect(
        z.toJSONSchema(operation.schema, { io: "input", unrepresentable: "any" }),
      ).toMatchObject({ type: "object" });
    }
    const review = createReviewOperations({
      accountId: "11111111-0000-4000-8000-000000000001",
      organizationId: "11111111-0000-4000-8000-000000000002",
      requestIds: ["11111111-0000-4000-8000-000000000003"],
      clientId: "direct",
      mode: "review",
    });
    expect([...review.keys()].sort()).toEqual([
      "list_music_release_cases",
      "read_music_release_case",
      "read_music_release_case_review",
      "record_music_release_case_review",
    ]);
    for (const [id, operation] of review) {
      const policy = Object.values(contextToolOperations).find(item => item.name === id);
      expect(policy).toMatchObject({
        readOnly: operation.effect !== "write",
        destructive: false,
        openWorld: false,
      });
      expect(policy).not.toMatchObject({ delegated: false });
      const schema = z.toJSONSchema(operation.schema, { io: "input", unrepresentable: "any" });
      for (const field of ["action", "organization_id", "account_id", "idempotency_key"])
        expect(schema.properties).not.toHaveProperty(field);
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
