import { createHash } from "node:crypto";
import { vi } from "vitest";

export const actor = "aaaaaaaa-1111-4111-8111-111111111111";
export const other = "22222222-2222-4222-8222-222222222222";
export const org = "bbbbbbbb-3333-4333-8333-333333333333";
export const registration = {
  feed_id: "gauges",
  source_id: "observatory",
  delivery: "event",
  format: "jsonl",
  starts_on: "2026-01-01",
  cadence: "daily",
  due_hour_utc: 9,
  missing_after_hours: 6,
  lookback_periods: 4,
  contract: {
    version: "weather-1",
    fields: [
      { name: "site", source: "station", type: "string" },
      { name: "rain", source: "mm", type: "decimal" },
    ],
    business_keys: ["site"],
  },
} as const;
export const key = { feed_id: "gauges", period: "2026-01-01" };
export const range = { feed_id: key.feed_id, from: key.period, through: key.period };

export function feedFixtures(
  revision = 1,
  period = key.period,
  lines = ['{"station":"001","mm":0.1}\r\n', '{"station":"002","mm":"0.2"}\n'],
) {
  // Independently construct the provider manifest over the exact original bytes.
  const chunks = lines.map(line => Buffer.from(line));
  const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
  const event = {
    ...key,
    period,
    revision,
    source_id: "observatory",
    source_version: `snapshot-${revision}`,
    kind: "data",
    source_sha256: sha256(Buffer.concat(chunks)),
    expected_rows: lines.length,
    pages: chunks.map(bytes => ({ bytes: bytes.length, sha256: sha256(bytes) })),
  };
  const load = vi.fn(async ({ page }: { page: number }) => chunks[page]);
  return { event, load, chunks };
}
