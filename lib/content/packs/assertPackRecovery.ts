import { z } from "zod";
import { hasPackTextContent } from "./hasPackTextContent";
import { packInspectionSchema } from "./packInspectionSchema";
import type { PackAsset, PackJob } from "./packTypes";

const text = z.string().refine(hasPackTextContent);
const completed = z.object({ state: z.literal("complete"), request_id: text });
const receipt = z.discriminatedUnion("state", [
  completed,
  z.object({ state: z.literal("accepted"), request_id: text, model: text }),
]);
const imageResult = completed.extend({
  data: z.object({ images: z.array(z.object({ url: text })) }),
});
const motionResult = completed.extend({ data: z.object({ video: z.object({ url: text }) }) });
const output = z.object({
  storage_key: text,
  content_type: text,
  bytes: z.number().int().positive(),
});

/** Only service-owned receipts may resume. A staged review must finish without new provider work. */
export function assertPackRecovery(job: PackJob, asset: PackAsset) {
  const state = asset.provider_state;
  const submissions = Object.entries(state).filter(([key]) => key.includes("submission"));
  if (!submissions.length || submissions.some(([, entry]) => !receipt.safeParse(entry).success))
    throw new Error(
      "Submission outcome is uncertain; no safe automatic retry is available. Reconcile the retained attempt.",
    );
  if (state.inspection === undefined) return;

  const count = asset.kind === "carousel" ? 4 : 1;
  const motion = asset.kind === "video";
  const video = motion || asset.kind === "visualizer";
  const saved = z
    .object({
      inspection: packInspectionSchema.refine(review => hasPackTextContent(review.reason)),
      caption: text,
      images: z.array(text).length(count),
      composition: z.object({
        files: z.array(output).length(count),
        probe: video
          ? z.object({
              audio: z.literal(true),
              duration: z
                .number()
                .refine(seconds => Math.abs(seconds - job.deliverables.video_seconds) <= 0.3),
              width: z.literal(1080),
              height: z.literal(1920),
            })
          : z.object({}),
      }),
    })
    .safeParse(state);
  const prefix = `${job.owner_id}/release-packs/`;
  const mismatch =
    "Saved inspection is incomplete or inconsistent. Reconcile the original attempt before retrying.";
  if (
    !saved.success ||
    asset.job_id !== job.id ||
    !Number.isSafeInteger(asset.attempt) ||
    asset.attempt < 1 ||
    !Number.isSafeInteger(asset.credits) ||
    asset.credits <= 0 ||
    asset.billed_credits !== asset.credits ||
    submissions.length !== count + Number(motion)
  )
    throw new Error(mismatch);

  const { images, composition } = saved.data;
  for (const [index, url] of images.entries()) {
    const result = imageResult.safeParse(state[`image_submission_${index}`]);
    if (!result.success || result.data.data.images[0]?.url !== url) throw new Error(mismatch);
  }
  if (motion) {
    const result = motionResult.safeParse(state.motion_submission);
    if (!result.success || result.data.data.video.url !== state.motion) throw new Error(mismatch);
  }
  const types = video ? ["video/mp4"] : ["image/png", "image/jpeg", "image/webp"];
  if (
    new Set(composition.files.map(file => file.storage_key)).size !== count ||
    composition.files.some(
      file =>
        !file.storage_key.startsWith(prefix) ||
        !/^[\w-]+\.\w+$/.test(file.storage_key.slice(prefix.length)) ||
        !types.includes(file.content_type),
    )
  )
    throw new Error(mismatch);
}
