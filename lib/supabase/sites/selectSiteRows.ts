import { siteTable } from "./siteTable";
/** The one definition of a workspace's site list: scope, artist filter, order and limit. */
export async function selectSiteRows<Row>(columns: string, ownerId: string, artistId?: string) {
  let query = siteTable()
    .select<string, Row>(columns)
    .eq("owner_id", ownerId)
    .order("updated_at", { ascending: false })
    .limit(100);
  if (artistId) query = query.eq("artist_id", artistId);
  const { data, error } = await query;
  if (error) throw new Error("Could not load sites. Check the Sites database migration.");
  return data;
}
