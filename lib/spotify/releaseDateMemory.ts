/** Upper bound on remembered albums, about 8 MB when full. */
const MAX_ALBUMS = 50_000;

/** Release dates almost never change; a day still lets a Spotify correction through. */
const DATE_TTL_MS = 24 * 60 * 60 * 1000;

/** Short, because an album without a date today may get one. */
const NO_DATE_TTL_MS = 10 * 60 * 1000;

const entries = new Map<string, { date: string | null; expiresAt: number }>();

/**
 * Album release dates held by this server instance, and lost with it. `null`
 * means Spotify recently said it has no date for the album; `undefined` means
 * nothing is known and Spotify should be asked.
 */
export const releaseDateMemory = {
  get(albumId: string): string | null | undefined {
    const entry = entries.get(albumId);
    if (!entry) return undefined;
    if (entry.expiresAt > Date.now()) return entry.date;
    entries.delete(albumId);
    return undefined;
  },
  set(albumId: string, date: string | null): void {
    entries.delete(albumId);
    const ttl = date === null ? NO_DATE_TTL_MS : DATE_TTL_MS;
    entries.set(albumId, { date, expiresAt: Date.now() + ttl });
    // Maps iterate in insertion order, so the first key is the oldest.
    if (entries.size > MAX_ALBUMS) entries.delete(entries.keys().next().value!);
  },
  clear(): void {
    entries.clear();
  },
};
