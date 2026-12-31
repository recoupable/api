import { selectSiteRows } from "./selectSiteRows";
import type { Site } from "@/lib/sites/schema";
export async function selectSites(ownerId: string, artistId?: string): Promise<Site[]> {
  return selectSiteRows<Site>("*", ownerId, artistId);
}
