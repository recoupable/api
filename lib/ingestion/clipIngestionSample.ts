/** Clip complete Unicode code points and identify partial source evidence. */
export function clipIngestionSample(value: string) {
  let sample = "";
  let count = 0;
  for (const point of value) {
    if (count++ === 200) return { sample, clipped: true };
    sample += point;
  }
  return { sample, clipped: false };
}
