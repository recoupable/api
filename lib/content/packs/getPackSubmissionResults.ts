import { z } from "zod";
import { hasPackTextContent } from "./hasPackTextContent";
import { mediaUrl } from "./releasePackSchema";
import type { PackAsset, PackJob } from "./packTypes";

// The service saves the provider's raw result. Keep the documented optional
// metadata, but each submitted pack request must produce just one file.
const file = z.strictObject({
  url: mediaUrl,
  file_name: z.string().max(512).nullish(),
  file_size: z.number().int().nonnegative().nullish(),
});
const image = file.extend({
  content_type: z.enum(["image/png", "image/jpeg", "image/webp"]).nullish(),
  width: z.number().int().positive().nullish(),
  height: z.number().int().positive().nullish(),
});
const results = z.union([
  z.strictObject({ images: z.tuple([image]) }),
  z.strictObject({
    video: file.extend({ content_type: z.literal("video/mp4").nullish() }),
    expanded_prompt: z.string().max(12000).nullish(),
    timings: z
      .record(z.string().max(64), z.number().nonnegative())
      .refine(value => Object.keys(value).length <= 32)
      .nullish(),
  }),
]);
const identity = z.strictObject({
  request_id: z.string().max(256).refine(hasPackTextContent),
  model: z.string().max(200).refine(hasPackTextContent),
  input_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  charge_credits: z.number().int().positive(),
});
const receipt = z.discriminatedUnion("state", [
  identity.extend({ state: z.literal("accepted") }),
  identity.extend({ state: z.literal("complete"), data: results }),
]);

/** Check the submitted prefix against this attempt's recorded billing before any resume. */
export function getPackSubmissionResults(job: PackJob, asset: PackAsset) {
  const state = asset.provider_state;
  const count = asset.kind === "carousel" ? 4 : 1;
  const video = asset.kind === "video";
  const submitted = Object.keys(state).filter(key => key.includes("submission")).length;
  const error =
    "Submission outcome is uncertain; no safe automatic retry is available. Reconcile the retained attempt.";
  if (
    asset.job_id !== job.id ||
    !Number.isSafeInteger(asset.attempt) ||
    asset.attempt < 1 ||
    !Number.isSafeInteger(asset.credits) ||
    asset.credits <= 0 ||
    !submitted ||
    submitted > count + Number(video)
  )
    throw new Error(error);

  // Use the saved split, never today's prices. Older video quotes contain a
  // stills line item but no execution configuration.
  const rates = job.quote?.execution_config?.rates;
  const stills = job.quote?.line_items?.find(item => item.category === "stills");
  let perImage = asset.credits / count;
  if (video) {
    if (rates) perImage = Math.round(rates.image_usd_per_unit * rates.credits_per_usd);
    else if (stills?.units)
      perImage = Math.round((stills.usd / stills.units) * (asset.credits / asset.maximum_usd));
    else throw new Error(error);
    if (perImage >= asset.credits) throw new Error(error);
  }
  if (!perImage || !Number.isSafeInteger(perImage) || perImage <= 0) throw new Error(error);

  const ids = new Set<string>();
  const images: string[] = [];
  let motion: string | undefined;
  let billed = 0;
  for (let index = 0; index < submitted; index++) {
    const isMotion = index === count;
    const key = isMotion ? "motion_submission" : `image_submission_${index}`;
    const parsed = receipt.safeParse(state[key]);
    if (!parsed.success) throw new Error(error);
    const entry = parsed.data;
    if (
      ids.has(entry.request_id) ||
      entry.charge_credits !== (isMotion ? asset.credits - perImage : perImage)
    )
      throw new Error(error);
    ids.add(entry.request_id);
    billed += entry.charge_credits;
    if (entry.state === "accepted") {
      if (index !== submitted - 1) throw new Error(error);
    } else if (!isMotion && "images" in entry.data) images.push(entry.data.images[0].url);
    else if (isMotion && "video" in entry.data) motion = entry.data.video.url;
    else throw new Error(error);
  }
  if (billed !== asset.billed_credits || billed > asset.credits) throw new Error(error);
  return { images, motion };
}
