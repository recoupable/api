import { selectPlaycountSnapshots } from "@/lib/supabase/playcount_snapshots/selectPlaycountSnapshots";
import { getAlbumReleaseDates } from "@/lib/spotify/getAlbumReleaseDates";

/**
 * Resolve the earliest Spotify release date for a catalog — the catalog-age
 * input to the valuation band. This reads the album ids off the catalog's newest
 * measurement run (playcount_snapshots) and resolves their dates from memory,
 * then Spotify. Best-effort: any gap (no snapshot, no album ids, token or
 * fetch failure) returns null and the caller falls back to the default age.
 *
 * @param catalogId - The catalog whose source run to inspect
 * @returns Earliest release date (ISO, Spotify precision), or null
 */
export async function getCatalogEarliestReleaseDate(catalogId: string): Promise<string | null> {
  const snapshots = await selectPlaycountSnapshots({ catalog: catalogId });
  const albumIds = snapshots.find(s => s.album_ids && s.album_ids.length > 0)?.album_ids;
  if (!albumIds) return null;

  // One request at a time, stopping at the first failure: a partial answer could
  // report too young a catalog, so it is discarded.
  const { dates, complete } = await getAlbumReleaseDates({
    albumIds,
    concurrency: 1,
    stopOnFailure: true,
  });
  if (!complete) return null;

  const releaseDates = [...dates.values()].sort();
  return releaseDates[0] ?? null;
}
