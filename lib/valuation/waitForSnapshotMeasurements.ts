import { selectSongMeasurements } from "@/lib/supabase/song_measurements/selectSongMeasurements";

const ATTEMPTS = 15;
const INTERVAL_MS = 6000;

/**
 * Polls the measurement store until the snapshot has at least one captured song
 * (value what lands, like the marketing valuation), or the ~90s bound elapses.
 *
 * The first check normally comes after one interval. A capture that is still
 * running may hold only some of its songs, so checking it sooner could value
 * fewer of them. Pass `captureDone` only for a snapshot already in state "done":
 * its measurements are all written, so it is checked at once. If that check is
 * empty (or the read failed), polling continues on the usual schedule.
 *
 * @param snapshotId - The snapshot to wait for
 * @param options.captureDone - The capture had already finished
 * @param options.sleep - Injected for tests
 * @returns true once a measurement lands, false if the bound elapses first.
 */
export async function waitForSnapshotMeasurements(
  snapshotId: string,
  {
    captureDone = false,
    sleep = ms => new Promise(r => setTimeout(r, ms)),
  }: { captureDone?: boolean; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const hasMeasurement = async () =>
    (await selectSongMeasurements({ snapshot: snapshotId, limit: 1 })).length > 0;

  if (captureDone && (await hasMeasurement())) return true;

  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    await sleep(INTERVAL_MS);
    if (await hasMeasurement()) return true;
  }
  return false;
}
