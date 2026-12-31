import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { getPackSubmissionResults } from "./getPackSubmissionResults";
import { hasPackTextContent } from "./hasPackTextContent";
import { packInspectionSchema } from "./packInspectionSchema";
import type { PackAsset, PackJob } from "./packTypes";

const text = z.string().refine(hasPackTextContent);
const output = z.object({
  storage_key: text,
  content_type: text,
  bytes: z.number().int().positive(),
});

/** Only service-owned receipts may resume. A staged review must finish without new provider work. */
export function assertPackRecovery(job: PackJob, asset: PackAsset) {
  const state = asset.provider_state;
  const results = getPackSubmissionResults(job, asset);
  const count = asset.kind === "carousel" ? 4 : 1;
  const motion = asset.kind === "video";
  const video = motion || asset.kind === "visualizer";
  const mismatch =
    "Saved inspection is incomplete or inconsistent. Reconcile the original attempt before retrying.";
  if (
    (state.images !== undefined &&
      (results.images.length !== count || !isDeepStrictEqual(state.images, results.images))) ||
    (state.motion !== undefined && state.motion !== results.motion)
  )
    throw new Error(mismatch);
  if (state.inspection === undefined && state.composition === undefined) return;

  const saved = z
    .object({
      inspection: packInspectionSchema.optional(),
      caption: text,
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
  if (
    !saved.success ||
    asset.billed_credits !== asset.credits ||
    state.images === undefined ||
    (motion && state.motion === undefined)
  )
    throw new Error(mismatch);

  const { composition } = saved.data;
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
