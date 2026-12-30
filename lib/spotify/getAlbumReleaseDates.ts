import generateAccessToken from "./generateAccessToken";
import getAlbums from "./getAlbums";
import { releaseDateMemory } from "./releaseDateMemory";

/** Spotify's GET /v1/albums caps ids at 20 per request. */
const SPOTIFY_ALBUM_BATCH = 20;

/**
 * Release dates by album id, asking Spotify only for albums this server
 * instance does not already remember.
 *
 * Only what Spotify actually answered is remembered: a date, or briefly that
 * there is none. Albums in a failed batch are asked for again on the next read.
 *
 * @param params.albumIds - Spotify album ids; duplicates are fine
 * @param params.concurrency - Spotify requests in flight at once
 * @param params.stopOnFailure - Skip the remaining batches once one fails
 * @returns The dates found, and whether every Spotify request needed succeeded
 */
export async function getAlbumReleaseDates({
  albumIds,
  concurrency,
  stopOnFailure = false,
}: {
  albumIds: string[];
  concurrency: number;
  stopOnFailure?: boolean;
}): Promise<{ dates: Map<string, string>; complete: boolean }> {
  const dates = new Map<string, string>();
  const unknown: string[] = [];
  for (const id of new Set(albumIds)) {
    const date = releaseDateMemory.get(id);
    if (date) dates.set(id, date);
    else if (date === undefined) unknown.push(id);
  }
  if (!unknown.length) return { dates, complete: true };

  const { access_token } = await generateAccessToken();
  if (!access_token) return { dates, complete: false };

  const batches: string[][] = [];
  for (let i = 0; i < unknown.length; i += SPOTIFY_ALBUM_BATCH) {
    batches.push(unknown.slice(i, i + SPOTIFY_ALBUM_BATCH));
  }

  // getAlbums walks its own batches sequentially, so the chunking has to happen
  // here for the requests to overlap.
  const asked = new Set(unknown);
  let complete = true;
  for (let i = 0; i < batches.length && (complete || !stopOnFailure); i += concurrency) {
    const wave = await Promise.all(
      batches.slice(i, i + concurrency).map(ids => getAlbums({ ids, accessToken: access_token })),
    );
    for (const { albums, missingIds } of wave) {
      if (!albums) complete = false;
      for (const album of albums ?? []) {
        if (album.release_date) dates.set(album.id, album.release_date);
      }
      // Only ids we asked about, and a date outranks "missing", so neither an
      // odd response nor an overlapping lookup can erase a known date.
      for (const id of [...(albums ?? []).map(album => album.id), ...(missingIds ?? [])]) {
        if (!asked.has(id)) continue;
        const date = dates.get(id);
        if (date || !releaseDateMemory.get(id)) releaseDateMemory.set(id, date ?? null);
      }
    }
  }
  return { dates, complete };
}
