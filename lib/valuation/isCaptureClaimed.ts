import { selectPlaycountSnapshots } from "@/lib/supabase/playcount_snapshots/selectPlaycountSnapshots";

/**
 * Whether a capture already has its catalog. The claim is the last write of
 * createSnapshotCatalog, so a claimed capture is only ever reused, while an
 * unclaimed one may be about to get a catalog from an overlapping request.
 *
 * @param snapshotId - The capture to look up
 * @returns true when claimed; false when not, or when the lookup fails, so the
 *   caller falls back to its normal wait
 */
export async function isCaptureClaimed(snapshotId: string): Promise<boolean> {
  try {
    const [snapshot] = await selectPlaycountSnapshots({ id: snapshotId });
    return Boolean(snapshot?.catalog);
  } catch (error) {
    console.error("Capture claim lookup failed; waiting as usual:", error);
    return false;
  }
}
