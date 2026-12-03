export function check(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { code: "INGESTION_CHECK_FAILED" });
}
