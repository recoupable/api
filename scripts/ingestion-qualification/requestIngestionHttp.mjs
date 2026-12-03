import { check } from "./check.mjs";

export async function requestIngestionHttp(
  origin,
  previewHeaders,
  { params = {}, key, body, statuses },
) {
  const url = new URL("/api/ingestion", origin);
  url.search = new URLSearchParams(params);
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: {
      ...previewHeaders,
      ...(key && { "x-api-key": key }),
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  check(statuses.includes(response.status), "Unexpected HTTP status " + response.status);
  const cache = response.headers.get("cache-control") ?? "";
  check(
    cache.includes("private") && cache.includes("no-store"),
    "Expected a private, uncached API response",
  );
  return { status: response.status, body: await response.json() };
}
