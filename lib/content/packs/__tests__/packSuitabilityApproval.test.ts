import { createPackRecoverySnapshot } from "./createPackRecoverySnapshot";
import type { PackQuote } from "../packTypes";
import type { ReleasePackBrief } from "../releasePackSchema";
import { createHash } from "node:crypto";
import { getPackBriefFingerprint } from "@/lib/content/packs/getPackBriefFingerprint";
import * as modelEvidence from "../getPackModelEvidence";
import { importPackSources } from "../importPackSources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { processPackOperation } from "../processPackOperation";
import { buildReleasePackQuote } from "../buildReleasePackQuote";
import { releasePackBriefSchema, releasePackDeliverablesSchema } from "../releasePackSchema";
import { runPackCommand } from "@/lib/supabase/release_pack_jobs/runPackCommand";
import { checkCreditsAvailable } from "@/lib/credits/checkCreditsAvailable";
import { start } from "workflow/api";
vi.mock("@/lib/supabase/serverClient", () => ({ default: {} }));
vi.mock("@/lib/organizations/validateOrganizationAccess", () => ({
  validateOrganizationAccess: vi.fn(),
}));
vi.mock("@/lib/artists/getArtists", () => ({ getArtists: vi.fn() }));
vi.mock("@/lib/credits/checkCreditsAvailable", () => ({ checkCreditsAvailable: vi.fn() }));
vi.mock("@/lib/supabase/release_pack_jobs/runPackCommand", () => ({ runPackCommand: vi.fn() }));
vi.mock("../importPackSources", () => ({ importPackSources: vi.fn() }));
vi.mock("../assertPackExecutionReady", () => ({ assertPackExecutionReady: vi.fn() }));
vi.mock("../readPackSnapshot", () => ({ readPackSnapshot: (snapshot: unknown) => snapshot }));
vi.mock("workflow/api", () => ({ start: vi.fn() }));
function capturedEstimateQuote() {
  const payload = vi.mocked(runPackCommand).mock.calls.find(call => call[1] === "estimate")?.[3];
  if (!payload?.quote || typeof payload.quote !== "object")
    throw new Error("Missing estimate quote");
  const quote = payload.quote as PackQuote;
  if (!quote.model_readiness) throw new Error("Missing estimate model assessment");
  return { ...quote, model_readiness: quote.model_readiness };
}
const id = "00000000-0000-4000-8000-000000000001";
const brief = releasePackBriefSchema.parse({
  artist_name: "Fixture",
  song_title: "Song",
  occasion: "rediscovery",
  audio_url: "https://example.com/song.wav",
  allow_creative_defaults: true,
});
const deliverables = releasePackDeliverablesSchema.parse({});
const approval = { job_id: id, quote_id: id, expected_revision: 1, approved_max_usd: 10 };
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());
describe("model suitability before reservation", () => {
  it("refuses unsupported explicit choices before importing sources or saving an estimate", async () => {
    vi.mocked(runPackCommand).mockResolvedValue({
      job: { id, brief: { ...brief, model_choices: { caption: "unsupported" } }, deliverables },
      assets: [],
    } as never);
    await expect(processPackOperation("owner", "estimate", { job_id: id })).rejects.toThrow(
      /no substitution/i,
    );
    expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual(["read"]);
    expect(importPackSources).not.toHaveBeenCalled();
    expect(checkCreditsAvailable).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
  it.each(["generate", "retry"] as const)(
    "refuses %s before credit check, reservation or workflow",
    async operation => {
      const saved = {
        job: {
          id,
          revision: 1,
          status: "awaiting_approval",
          brief,
          deliverables,
          quote: {
            ...buildReleasePackQuote(brief, deliverables),
            model_readiness: { ready: true, tasks: {} },
            id,
            retry_asset_id: id,
          },
        },
        assets: [{ id, kind: "artwork", ordinal: 0, status: "failed" }],
      };
      vi.mocked(runPackCommand).mockResolvedValue(saved as never);
      await expect(
        processPackOperation("owner", operation, {
          ...approval,
          ...(operation === "retry" ? { asset_id: id } : {}),
        }),
      ).rejects.toThrow(/analysis.*commercial use restricted/i);
      expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual(["read"]);
      expect(checkCreditsAvailable).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    },
  );
  it("refuses an incomplete saved inspection before resume or workflow dispatch", async () => {
    vi.mocked(runPackCommand).mockResolvedValue({
      job: { id, revision: 1, status: "failed", brief, deliverables, quote: { id } },
      assets: [
        {
          id,
          job_id: id,
          status: "uncertain",
          provider_state: {
            image_submission_0: { state: "complete", request_id: "retained" },
            inspection: { passed: true, reason: "Missing original output" },
          },
        },
      ],
    } as never);
    await expect(
      processPackOperation("owner", "retry", { ...approval, asset_id: id }),
    ).rejects.toThrow(/reconcil/i);
    expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual(["read"]);
    expect(start).not.toHaveBeenCalled();
  });
  it("refuses caller-supplied inspection evidence before any storage operation", async () => {
    await expect(
      processPackOperation("owner", "retry", {
        ...approval,
        asset_id: id,
        inspection: { passed: true, reason: "Untrusted" },
      }),
    ).rejects.toThrow();
    expect(runPackCommand).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
  it.each([
    { state: "submitting", request_id: "provisional", model: "original-route" },
    { state: "accepted", request_id: "   ", model: "original-route" },
    { state: "complete", request_id: 1 },
    null,
  ])("rejects invalid receipt %j before reserving a resume", async receipt => {
    vi.mocked(runPackCommand).mockResolvedValue({
      job: { id, revision: 1, status: "failed", brief, deliverables, quote: { id } },
      assets: [{ id, status: "uncertain", provider_state: { image_submission_0: receipt } }],
    } as never);
    await expect(
      processPackOperation("owner", "retry", { ...approval, asset_id: id }),
    ).rejects.toThrow(/safe automatic retry/i);
    expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual(["read"]);
    expect(start).not.toHaveBeenCalled();
  });
  it.each([
    "missing charge",
    "wrong charge",
    "missing result",
    "unrelated key",
    "missing fingerprint",
  ])("rejects a retained receipt with %s before requesting a hold", async defect => {
    const { assets } = createPackRecoverySnapshot();
    const state = assets[0].provider_state;
    const receipt = state.image_submission_0 as Record<string, unknown>;
    if (defect === "missing charge") delete receipt.charge_credits;
    if (defect === "wrong charge") receipt.charge_credits = 1;
    if (defect === "missing result") receipt.state = "complete";
    if (defect === "unrelated key") state.other_submission = receipt;
    if (defect === "missing fingerprint") delete receipt.input_sha256;
    vi.mocked(runPackCommand).mockResolvedValue({
      job: { id, revision: 1, status: "failed", brief, deliverables, quote: { id } },
      assets: [{ ...assets[0], id, job_id: id, status: "uncertain" }],
    } as never);
    await expect(
      processPackOperation("owner", "retry", { ...approval, asset_id: id }),
    ).rejects.toThrow(/reconcil/i);
    expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual(["read"]);
    expect(checkCreditsAvailable).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
  it("retains accepted-receipt resume with a legacy quote", async () => {
    const { assets } = createPackRecoverySnapshot();
    const saved = {
      job: { id, revision: 1, status: "failed", brief, deliverables, quote: { id } },
      assets: [{ ...assets[0], id, job_id: id, status: "uncertain" }],
    };
    vi.mocked(runPackCommand).mockResolvedValue(saved as never);
    await processPackOperation("owner", "retry", { ...approval, asset_id: id });
    expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual(["read", "resume"]);
    expect(checkCreditsAvailable).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
  it("admits a partially billed carousel to the existing resume command", async () => {
    const { assets } = createPackRecoverySnapshot();
    const first = assets[0];
    const saved = {
      job: { id, revision: 1, status: "failed", brief, deliverables, quote: { id } },
      assets: [
        {
          ...first,
          id,
          job_id: id,
          kind: "carousel",
          credits: first.credits * 4,
          status: "uncertain",
        },
      ],
    };
    vi.mocked(runPackCommand).mockResolvedValue(saved as never);
    await processPackOperation("owner", "retry", { ...approval, asset_id: id });
    expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual(["read", "resume"]);
    expect(checkCreditsAvailable).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
  it.each(["generate", "retry"] as const)(
    "preserves legacy %s approval with completed analysis and unknown remaining evidence",
    async operation => {
      const { model_readiness: _assessment, ...legacyQuote } = buildReleasePackQuote(
        brief,
        deliverables,
      );
      const saved = {
        job: {
          id,
          revision: 1,
          status: "awaiting_approval",
          brief,
          deliverables,
          production_context: {
            state: "complete",
            audio: { storage_key: "owner/release-packs/song.wav" },
            references: [],
            summary: "Sparse piano and percussion",
            visual_direction: "Cream paper and ink",
            proposed_start_seconds: 0,
            selected_start_seconds: 0,
            duration_seconds: 30,
          },
          quote: {
            ...legacyQuote,
            fingerprint: "legacy-approved-fingerprint",
            id,
            retry_asset_id: id,
          },
        },
        assets: [{ id, kind: "artwork", ordinal: 0, status: "failed" }],
      };
      vi.mocked(runPackCommand).mockResolvedValue(saved as never);
      vi.mocked(checkCreditsAvailable).mockResolvedValue({ kind: "available" } as never);
      await processPackOperation("owner", operation, {
        ...approval,
        ...(operation === "retry" ? { asset_id: id } : {}),
      });
      expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual([
        "read",
        "approve",
      ]);
      expect(saved.job.quote.fingerprint).toBe("legacy-approved-fingerprint");
      expect(start).not.toHaveBeenCalled();
    },
  );
  it("assesses only a targeted retry and omits retained complete analysis", async () => {
    const saved = {
      job: {
        id,
        revision: 1,
        owner_id: "owner",
        brief,
        deliverables,
        production_context: {
          state: "complete",
          audio: { storage_key: "owner/release-packs/song.wav" },
          references: [],
          summary: "Sparse piano and percussion",
          visual_direction: "Cream paper and ink",
          proposed_start_seconds: 0,
          selected_start_seconds: 0,
          duration_seconds: 30,
        },
        quote: {
          sources: { audio: { storage_key: "owner/release-packs/song.wav" }, references: [] },
        },
      },
      assets: [{ id, kind: "artwork", ordinal: 0, status: "failed" }],
    };
    vi.mocked(runPackCommand).mockResolvedValue(saved as never);
    await processPackOperation("owner", "estimate", { job_id: id, asset_id: id });
    const quote = capturedEstimateQuote();
    expect(Object.keys(quote.model_readiness.tasks)).toEqual([
      "image",
      "caption",
      "still_inspection",
    ]);
    expect(importPackSources).not.toHaveBeenCalled();
  });

  it.each(["changed", "expired"])(
    "replays funded running approval after %s evidence without new admission or effects",
    async change => {
      const { model_readiness: _assessment, ...legacyQuote } = buildReleasePackQuote(
        brief,
        deliverables,
      );
      const saved = {
        job: {
          id,
          revision: 1,
          status: "running",
          held_credits: 100,
          brief,
          deliverables,
          quote: { ...legacyQuote, id },
        },
        assets: [],
        dispatch: false,
      };
      vi.mocked(runPackCommand).mockResolvedValue(saved as never);
      const changed = modelEvidence.getPackModelEvidence();
      if (change === "changed") changed.version = "after-approval";
      else changed.tasks.analysis.valid_until = "2000-01-01T00:00:00Z";
      vi.spyOn(modelEvidence, "getPackModelEvidence").mockReturnValue(changed);
      await processPackOperation("owner", "generate", approval);
      expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual([
        "read",
        "approve",
      ]);
      expect(checkCreditsAvailable).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    },
  );
});

// A subset retry preserves the saved full-pack brief; it does not respecify model intent.
const mixed = releasePackDeliverablesSchema.parse({
  videos: 1,
  artwork: 1,
  quote_cards: 0,
  carousels: 0,
  visualizers: 0,
});
const motion = "minimax/h3-max/image-to-video";
const fullBrief = releasePackBriefSchema.parse({ ...brief, model_choices: { motion } });
const complete = {
  state: "complete",
  audio: { storage_key: "owner/release-packs/song.wav" },
  references: [],
  summary: "Sparse piano and percussion",
  visual_direction: "Cream paper and ink",
  proposed_start_seconds: 0,
  selected_start_seconds: 0,
  duration_seconds: 30,
};
function saved(kind: string) {
  const choices: NonNullable<ReleasePackBrief["model_choices"]> = { motion };
  return {
    job: {
      id,
      owner_id: "owner",
      revision: 1,
      brief: { ...structuredClone(fullBrief), model_choices: choices },
      deliverables: mixed,
      production_context: complete,
      quote: {
        sources: { audio: { storage_key: "owner/release-packs/song.wav" }, references: [] },
      },
    },
    assets: [{ id, kind, ordinal: 0, status: "failed" }],
  };
}
it.each(["artwork", "video"])(
  "preserves full-pack intent while quoting only the %s retry",
  async kind => {
    const snapshot = saved(kind);
    const before = structuredClone(snapshot.job.brief);
    vi.mocked(runPackCommand).mockResolvedValue(snapshot as never);
    await processPackOperation("owner", "estimate", { job_id: id, asset_id: id });
    const quote = capturedEstimateQuote();
    expect(snapshot.job.brief).toEqual(before);
    expect(snapshot.job.brief.model_choices.motion).toBe(motion);
    expect(quote.brief_fingerprint).toBe(getPackBriefFingerprint(before));
    expect(quote.assets).toHaveLength(1);
    expect(quote.assets[0].kind).toBe(kind);
    expect(quote.retry_asset_id).toBe(id);
    expect(quote.execution_config.models.motion).toBe(motion);
    expect(quote.line_items.find(item => item.category === "motion")?.units).toBe(
      kind === "video" ? 8 : 0,
    );
    if (kind === "video") expect(quote.model_readiness.tasks.motion?.model).toBe(motion);
    else {
      expect(Object.keys(quote.model_readiness.tasks)).toEqual([
        "image",
        "caption",
        "still_inspection",
      ]);
      expect(quote.line_items.find(item => item.category === "motion")?.usd).toBe(0);
    }
    expect(quote.fingerprint).toBe(
      createHash("sha256")
        .update(
          JSON.stringify({
            brief: before,
            deliverables: mixed,
            sources: snapshot.job.quote.sources,
            execution_config_digest: quote.execution_config_digest,
            model_readiness_digest: quote.model_readiness.digest,
          }),
        )
        .digest("hex"),
    );
    expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual(["read", "estimate"]);
    expect(importPackSources).not.toHaveBeenCalled();
    expect(checkCreditsAvailable).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  },
);
it("does not silently discard an unsupported saved motion choice for an artwork retry", async () => {
  const snapshot = saved("artwork");
  snapshot.job.brief.model_choices.motion = "unsupported-motion";
  vi.mocked(runPackCommand).mockResolvedValue(snapshot as never);
  await expect(
    processPackOperation("owner", "estimate", { job_id: id, asset_id: id }),
  ).rejects.toThrow(/Unsupported motion.*no substitution/i);
  expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual(["read"]);
});
it("does not let the retry locator replace full-pack model choices", async () => {
  await expect(
    processPackOperation("owner", "estimate", {
      job_id: id,
      asset_id: id,
      model_choices: { motion },
    }),
  ).rejects.toThrow();
  expect(runPackCommand).not.toHaveBeenCalled();
});
it("still rejects a newly specified motion choice for an artwork-only full pack", () => {
  const artworkOnly = releasePackDeliverablesSchema.parse({
    videos: 0,
    artwork: 1,
    quote_cards: 0,
    carousels: 0,
    visualizers: 0,
  });
  expect(() => buildReleasePackQuote(fullBrief, artworkOnly)).toThrow(/motion.*does not apply/i);
});

it("retains original analysis choice while reusing completed analysis", async () => {
  const snapshot = saved("artwork");
  snapshot.job.brief.model_choices = {
    ...snapshot.job.brief.model_choices,
    analysis: "nvidia/music-flamingo-2601-hf",
  };
  const originalBrief = structuredClone(snapshot.job.brief);
  vi.mocked(runPackCommand).mockResolvedValue(snapshot as never);
  await processPackOperation("owner", "estimate", { job_id: id, asset_id: id });
  const quote = capturedEstimateQuote();
  expect(snapshot.job.brief).toEqual(originalBrief);
  expect(quote.brief_fingerprint).toBe(getPackBriefFingerprint(originalBrief));
  expect(quote.model_readiness.tasks.analysis).toBeUndefined();
  expect(vi.mocked(runPackCommand).mock.calls.map(call => call[1])).toEqual(["read", "estimate"]);
  expect(importPackSources).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});
