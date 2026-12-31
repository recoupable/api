import { selectSiteRows } from "./selectSiteRows";
import type { Site, SiteSummary } from "@/lib/sites/schema";
// Stated here because inferring JSON paths through SiteSnapshot is too deep for TypeScript.
type Row = Pick<Site, "id" | "name" | "assets" | "published_at" | "updated_at"> &
  NonNullable<SiteSummary["draft"]>["design"];
/** Same sites and order as selectSites, without reading page code out of the database. */
export async function selectSiteSummaries(ownerId: string, artistId?: string) {
  const rows = await selectSiteRows<Row>(
    "id,name,assets,published_at,updated_at,background:draft->design->background,foreground:draft->design->foreground,headline:draft->design->headline",
    ownerId,
    artistId,
  );
  return rows.map((site): SiteSummary => {
    const { background, foreground, headline } = site;
    const image = site.assets.find(asset => asset.type === "image");
    return {
      id: site.id,
      name: site.name,
      assets: image ? [{ url: image.url, type: image.type }] : [],
      draft:
        (background ?? foreground ?? headline) == null
          ? null
          : { design: { background, foreground, headline } },
      // Every write sets or clears published and published_at in the same update.
      published: site.published_at !== null,
      updated_at: site.updated_at,
    };
  });
}
