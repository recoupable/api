import { key } from "./feedFixtures";

export function emptyEvent(revision: number, period = key.period) {
  return {
    ...key,
    period,
    revision,
    kind: "no_activity",
    source_id: "observatory",
    source_version: `none-${revision}`,
    confirmation: "notice-101",
  };
}
