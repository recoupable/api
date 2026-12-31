import { z } from "zod";
import { conceptPitchSchema } from "./production/conceptSchema";
import { returnUrlSchema } from "./fanConnection/schema";
import type { ReleaseContext, CreativeDirection, CreativeReview } from "./production/schema";
import type { BrandWorld } from "./brandWorld/schema";

export const httpsUrl = z
  .string()
  .url()
  .refine(value => value.startsWith("https://"), "Use an HTTPS link");
export const assetSchema = z.object({
  url: httpsUrl,
  name: z.string().max(200),
  type: z.enum(["image", "audio", "video"]),
  generation: z
    .object({
      provider: z.enum(["higgsfield", "fal", "gateway"]),
      model: z.string(),
      requestId: z.string(),
      rationale: z.string().optional(),
      durationMs: z.number().optional(),
    })
    .optional(),
});
export const experienceSchema = z.object({
  html: z.string().min(1).max(60000),
  css: z.string().max(40000),
  javascript: z.string().max(80000),
});
export const designSchema = z.object({
  headline: z.string().min(1).max(160),
  eyebrow: z.string().max(100),
  description: z.string().max(1200),
  buttonLabel: z.string().max(50),
  signupHeading: z.string().max(100),
  background: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  foreground: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  layout: z.enum(["editorial", "poster", "split"]),
  font: z.enum(["serif", "sans"]),
  experience: experienceSchema.optional(),
});
export const siteInputSchema = z
  .object({
    organizationId: z.string().uuid().nullable().default(null),
    artistId: z.string().uuid().nullable().default(null),
    name: z.string().trim().max(120).default(""),
    brief: z.string().trim().max(6000).default(""),
    releaseUrl: z.union([httpsUrl, z.literal("")]).default(""),
    assets: z.array(assetSchema).max(8).default([]),
  })
  .strict()
  .refine(input => Boolean(input.releaseUrl || (input.name && input.brief)), {
    message: "Add a Spotify link, or a name and brief.",
  });
export const actionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("concepts"),
      revision: z.number().int().nonnegative(),
      instruction: z.string().trim().max(6000).default(""),
      contextBriefId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("delete"),
      revision: z.number().int().nonnegative(),
      generationToken: z.string().min(1).max(3000).optional(),
    })
    .strict(),
  z.object({ action: z.literal("generation"), token: z.string().min(1).max(3000) }).strict(),
  z
    .object({
      action: z.literal("generate"),
      approvedConcept: conceptPitchSchema.optional(),
      revision: z.number().int().nonnegative(),
      instruction: z.string().trim().max(6000).default(""),
      background: z.boolean().default(true),
      contextBriefId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("publish"),
      generationToken: z.string().min(1).max(3000).optional(),
      revision: z.number().int().nonnegative(),
      returnUrl: returnUrlSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("unpublish"),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
]);
export type SiteDesign = z.infer<typeof designSchema>;
export type SiteAsset = z.infer<typeof assetSchema>;
export type SiteSnapshot = {
  artistName?: string;
  name: string;
  releaseUrl: string;
  assets: SiteAsset[];
  design: SiteDesign;
  production?: {
    version: 1;
    context: ReleaseContext;
    direction: CreativeDirection;
    reviews: CreativeReview[];
    status: "reviewed" | "needs-review";
  };
  brandWorld?: { version: 1; model: string; sourceAssets: SiteAsset[]; specification: BrandWorld };
};
export type Site = {
  id: string;
  owner_id: string;
  created_by: string;
  artist_id: string | null;
  name: string;
  brief: string;
  release_url: string;
  assets: SiteAsset[];
  draft: SiteSnapshot | null;
  published: SiteSnapshot | null;
  revision: number;
  published_at: string | null;
  created_at: string;
  updated_at: string;
};
/** One card in a list of sites: the parts of a Site a list shows, without page code. */
export type SiteSummary = Pick<Site, "id" | "name" | "updated_at"> & {
  /** The first image only. */
  assets: Pick<SiteAsset, "url" | "type">[];
  draft: {
    design: Record<"background" | "foreground" | "headline", string | null>;
  } | null;
  published: boolean;
};

export const playerThemeSchema = z.object({
  background: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  foreground: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  font: z.enum(["serif", "sans"]),
  title: z.string().max(120),
  artwork: z.union([httpsUrl, z.literal("")]),
});
export type PlayerTheme = z.infer<typeof playerThemeSchema>;
