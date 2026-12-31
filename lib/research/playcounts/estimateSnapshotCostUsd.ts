/** Estimate the capture cost at the actor price of $3 per 1,000 album URLs. */
export function estimateSnapshotCostUsd(albumCount: number): number {
  return Number((albumCount * 0.003).toFixed(4));
}
