import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { producePackAssetStep } from "@/app/workflows/packs/producePackAssetStep";
import { runPackCommand } from "@/lib/supabase/release_pack_jobs/runPackCommand";
import fal from "@/lib/fal/server";
import { generateText } from "ai";
import { composePackMedia } from "../composePackMedia";
import { inspectPackMedia } from "../inspectPackMedia";
import { createPackRecoveryCommandMock } from "./createPackRecoveryCommandMock";
import { createPackRecoverySnapshot } from "./createPackRecoverySnapshot";
import { buildReleasePackQuote } from "../buildReleasePackQuote";
import { isPackAssetUsable } from "../isPackAssetUsable";

vi.mock("@/lib/supabase/release_pack_jobs/runPackCommand", () => ({ runPackCommand: vi.fn() }));
vi.mock("@/lib/fal/server", () => ({
  default: { queue: { submit: vi.fn(), status: vi.fn(), result: vi.fn() } },
}));
vi.mock("ai", () => ({ generateText: vi.fn() }));
vi.mock("../composePackMedia", () => ({ composePackMedia: vi.fn() }));
vi.mock("../inspectPackMedia", () => ({ inspectPackMedia: vi.fn() }));

const actor = { accountId: "owner" };
const review = { passed: true, reason: "Synthetic inspection" };
const file = {
  storage_key: "owner/release-packs/result.png",
  content_type: "image/png",
  bytes: 10,
};
function rendered() {
  const saved = createPackRecoverySnapshot();
  const asset = saved.assets[0];
  const images = ["https://example.invalid/image.png"];
  const state = asset.provider_state;
  state.image_submission_0 = {
    ...(state.image_submission_0 as object),
    state: "complete",
    data: { images: [{ url: images[0] }] },
  };
  state.images = images;
  state.composition = { files: [file], probe: {} };
  const command = createPackRecoveryCommandMock(saved, actor);
  vi.mocked(runPackCommand).mockImplementation(command);
  return { saved, asset, command };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(inspectPackMedia).mockResolvedValue(review);
});
afterEach(() => {
  for (const mock of [
    fal.queue.submit,
    fal.queue.status,
    fal.queue.result,
    generateText,
    composePackMedia,
  ])
    expect(mock).not.toHaveBeenCalled();
});
it("never replaces an interrupted finish with a paid-retry failure after inspection", async () => {
  const { saved, asset, command } = rendered();
  const original = structuredClone(asset.provider_state.image_submission_0);
  let interrupted = false;
  vi.mocked(runPackCommand).mockImplementation(async (...args) => {
    if (!interrupted && args[1] === "finish_asset") {
      interrupted = true;
      throw new Error("Final write interrupted");
    }
    return command(...args);
  });
  await expect(producePackAssetStep(actor, saved.job, asset.id, true)).rejects.toThrow(
    "Final write interrupted",
  );
  expect(asset.provider_state.inspection).toEqual(review);
  expect(asset.status).toBe("running");
  expect(isPackAssetUsable(asset)).toBe(false);
  expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).toEqual([
    "read",
    "phase",
    "finish_asset",
    "read",
  ]);

  // The RPC settles a running, submitted asset as uncertain. A separately
  // approved resume restores it to running on the same attempt.
  vi.mocked(runPackCommand).mockClear();
  await producePackAssetStep(actor, saved.job, asset.id, true);
  expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).toEqual(["read", "finish_asset"]);
  expect(inspectPackMedia).toHaveBeenCalledOnce();
  expect(asset.provider_state.image_submission_0).toEqual(original);
  expect(asset.attempt).toBe(1);
  expect(asset.files).toEqual([file]);
  expect(asset.qa).toEqual(review);
  expect(isPackAssetUsable(asset)).toBe(true);
});
it("retains the rendered file without granting success after an inspection error", async () => {
  const { saved, asset } = rendered();
  vi.mocked(inspectPackMedia).mockRejectedValueOnce(new Error("Video analysis failed: 400"));
  await producePackAssetStep(actor, saved.job, asset.id, true);
  expect(asset.status).toBe("failed");
  expect(asset.files).toEqual([file]);
  expect(asset.provider_state.inspection).toBeUndefined();
  expect(isPackAssetUsable(asset)).toBe(false);
});
it("recognizes a committed finish whose acknowledgement was lost, without a second write", async () => {
  const { saved, asset, command } = rendered();
  vi.mocked(runPackCommand).mockImplementation(async (...args) => {
    const res = await command(...args);
    if (args[1] === "finish_asset") throw new Error("Response lost");
    return res;
  });
  await producePackAssetStep(actor, saved.job, asset.id, true);
  expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).toEqual([
    "read",
    "phase",
    "finish_asset",
    "read",
  ]);
  expect(asset.qa).toEqual(review);
  expect(isPackAssetUsable(asset)).toBe(true);
});
it.each(["failed", "completed", "uncertain", "pending"] as const)(
  "does not restart a %s asset on stale resume delivery",
  async status => {
    const { saved, asset } = rendered();
    asset.status = status;
    const before = structuredClone(asset);
    await producePackAssetStep(actor, saved.job, asset.id, true);
    expect(asset).toEqual(before);
    expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).toEqual(["read"]);
    expect(inspectPackMedia).not.toHaveBeenCalled();
  },
);
it.each([
  ["malformed review", { inspection: { passed: "true", reason: "Synthetic" } }],
  ["blank caption", { caption: "  " }],
  [
    "foreign file",
    {
      composition: {
        files: [{ ...file, storage_key: "elsewhere/release-packs/p.png" }],
        probe: {},
      },
    },
  ],
  ["missing composition", { composition: undefined }],
  ["incomplete submission", { image_submission_0: { state: "accepted", request_id: "pending" } }],
  ["missing images", { images: undefined }],
  ["blank inspection reason", { inspection: { passed: true, reason: " " } }],
  ["unrelated output", { images: ["https://example.invalid/other.png"] }],
  ["extra submission", { image_submission_1: { state: "complete", request_id: "extra" } }],
  ["untrusted status", { inspection: { ...review, user_verified: true } }],
  ["blank receipt ID", { image_submission_0: { state: "complete", request_id: "   " } }],
] as const)(
  "stops a saved inspection with %s before effects or finalization",
  async (_label, patch) => {
    const { saved, asset } = rendered();
    Object.assign(asset.provider_state, { inspection: review }, patch);
    await expect(producePackAssetStep(actor, saved.job, asset.id, true)).rejects.toThrow(
      /reconcil/i,
    );
    expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).toEqual(["read"]);
    expect(inspectPackMedia).not.toHaveBeenCalled();
    expect(isPackAssetUsable(asset)).toBe(false);
  },
);
it("does not overwrite an inspection whose phase acknowledgement was lost", async () => {
  const { saved, asset, command } = rendered();
  vi.mocked(runPackCommand).mockImplementation(async (...args) => {
    const res = await command(...args);
    if (args[1] === "phase" && args[3]?.phase === "inspection") throw new Error("Response lost");
    return res;
  });
  await expect(producePackAssetStep(actor, saved.job, asset.id, true)).rejects.toThrow(
    "Response lost",
  );
  expect(asset.provider_state.inspection).toEqual(review);
  expect(asset.status).toBe("running");
  expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).not.toContain("finish_asset");
  expect(isPackAssetUsable(asset)).toBe(false);
});
it("does not silently treat another attempt's terminal state as a committed finish", async () => {
  const { saved, asset, command } = rendered();
  vi.mocked(runPackCommand).mockImplementation(async (...args) => {
    if (args[1] === "finish_asset") {
      asset.attempt++;
      asset.status = "completed";
      throw new Error("Attempt changed");
    }
    return command(...args);
  });
  await expect(producePackAssetStep(actor, saved.job, asset.id, true)).rejects.toThrow(
    "Attempt changed",
  );
  expect(vi.mocked(runPackCommand).mock.calls.filter(c => c[1] === "finish_asset")).toHaveLength(1);
});

it.each(["owner_id", "workflow_run_id", "id", "revision"] as const)(
  "ignores stale resume delivery after a change of %s",
  async field => {
    const { saved, asset } = rendered();
    const prepared = structuredClone(saved.job);
    vi.mocked(runPackCommand).mockResolvedValueOnce({
      ...saved,
      job: { ...saved.job, [field]: field === "revision" ? 2 : "other" },
    });
    await producePackAssetStep(actor, prepared, asset.id, true);
    expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).toEqual(["read"]);
    expect(inspectPackMedia).not.toHaveBeenCalled();
  },
);
it("does not acknowledge a different stored provider result on the same attempt", async () => {
  const { saved, asset, command } = rendered();
  vi.mocked(runPackCommand).mockImplementation(async (...args) => {
    const result = await command(...args);
    if (args[1] === "finish_asset") {
      asset.provider_state.image_submission_0 = { state: "complete", request_id: "different" };
      throw new Error("Acknowledgement lost");
    }
    return result;
  });
  await expect(producePackAssetStep(actor, saved.job, asset.id, true)).rejects.toThrow(
    "Acknowledgement lost",
  );
  expect(vi.mocked(runPackCommand).mock.calls.filter(c => c[1] === "finish_asset")).toHaveLength(1);
});
it("does not re-reserve incomplete charges to finalize an inspection", async () => {
  const { saved, asset } = rendered();
  asset.provider_state.inspection = review;
  Object.assign(asset, { billed_credits: asset.credits - 1 });
  await expect(producePackAssetStep(actor, saved.job, asset.id, true)).rejects.toThrow(/reconcil/i);
  expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).toEqual(["read"]);
});
it("keeps a saved negative review failed, without requesting another inspection", async () => {
  const { saved, asset } = rendered();
  asset.provider_state.inspection = { passed: false, reason: "Illegible title" };
  await producePackAssetStep(actor, saved.job, asset.id, true);
  expect(asset.status).toBe("failed");
  expect(asset.qa).toEqual({ passed: false, reason: "Illegible title" });
  expect(isPackAssetUsable(asset)).toBe(false);
  expect(inspectPackMedia).not.toHaveBeenCalled();
});

function reviewedVideo() {
  const { saved, asset } = rendered();
  const { job } = saved;
  job.deliverables = { ...job.deliverables, videos: 1, artwork: 0 };
  if (!job.quote) throw new Error("Fixture needs an approved quote");
  job.quote = { ...job.quote, ...buildReleasePackQuote(job.brief, job.deliverables) };
  const motion = "https://example.invalid/motion.mp4";
  const output = {
    ...file,
    storage_key: "owner/release-packs/reviewed.mp4",
    content_type: "video/mp4",
  };
  const probe = {
    audio: true,
    duration: job.deliverables.video_seconds,
    width: 1080,
    height: 1920,
  };
  const motionCharge = job.quote.credits - asset.credits;
  Object.assign(asset, job.quote.assets[0], { files: [], billed_credits: job.quote.credits });
  job.consumed_credits = job.quote.credits;
  Object.assign(asset.provider_state, {
    motion,
    motion_submission: {
      state: "complete",
      request_id: "motion-request",
      model: "original-motion",
      charge_credits: motionCharge,
      data: { video: { url: motion } },
    },
    composition: { files: [output], probe },
    inspection: review,
  });
  return { job, asset, output, probe };
}

it("finishes a charged video from its own saved phases with no inspection or generation", async () => {
  const { job, asset, output } = reviewedVideo();
  const original = structuredClone(asset.provider_state);
  await producePackAssetStep(actor, job, asset.id, true);
  expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).toEqual(["read", "finish_asset"]);
  expect(inspectPackMedia).not.toHaveBeenCalled();
  expect(asset.provider_state).toEqual(original);
  expect(asset.files).toEqual([output]);
  expect(isPackAssetUsable(asset)).toBe(true);
});

it.each([{ audio: false }, { duration: 2 }, { width: 0 }, { height: 0 }])(
  "rejects inconsistent video probe %j",
  async patch => {
    const { job, asset, probe } = reviewedVideo();
    Object.assign(probe, patch);
    await expect(producePackAssetStep(actor, job, asset.id, true)).rejects.toThrow(/reconcil/i);
    expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).toEqual(["read"]);
    expect(inspectPackMedia).not.toHaveBeenCalled();
  },
);

it("rejects a different motion result even if the image receipt matches", async () => {
  const { job, asset } = reviewedVideo();
  asset.provider_state.motion = "https://example.invalid/different.mp4";
  await expect(producePackAssetStep(actor, job, asset.id, true)).rejects.toThrow(/reconcil/i);
  expect(vi.mocked(runPackCommand).mock.calls.map(c => c[1])).toEqual(["read"]);
  expect(inspectPackMedia).not.toHaveBeenCalled();
});
