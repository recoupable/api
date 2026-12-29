import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { afterEach, beforeEach, test, vi } from "vitest";
import { readIngestionRequestBody } from "../../lib/ingestion/readIngestionRequestBody.ts";
import { serveLocalIngestion } from "./serveLocalIngestion.mjs";

const routes = vi.hoisted(() => ({ POST: vi.fn(), GET: vi.fn() }));
vi.mock("../../app/api/ingestion/route.ts", () => routes);
vi.mock("../../app/mcp/route.ts", () => routes);

let server;
beforeEach(async () => {
  server = await serveLocalIngestion();
});
afterEach(async () => {
  await server.close();
  vi.resetAllMocks();
});

test("the bounded reader can reject an unfinished POST", async () => {
  routes.POST.mockImplementation(async incoming => {
    await assert.rejects(readIngestionRequestBody(incoming), /Request too large/);
    return new Response(null, { status: 413 });
  });
  const client = request(server.origin + "/api/ingestion", { method: "POST" });
  try {
    const response = once(client, "response", { signal: AbortSignal.timeout(2500) });
    const chunk = Buffer.alloc(65536);
    for (let i = 0; i < 49; i++) client.write(chunk);
    // A buffering adapter will wait for end(), which this client deliberately withholds.
    const [rejected] = await response;
    assert.equal(rejected.statusCode, 413);
    rejected.resume();
  } finally {
    client.destroy();
  }
});

test("MCP events arrive while the response stream is still open", async () => {
  const cancelled = Promise.withResolvers();
  routes.GET.mockImplementation(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: first\n\n"));
          },
          cancel() {
            cancelled.resolve();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const response = await fetch(server.origin + "/mcp", { signal: AbortSignal.timeout(2500) });
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const reader = response.body.getReader();
  const { value, done } = await reader.read();
  assert.equal(done, false);
  assert.equal(new TextDecoder().decode(value), "data: first\n\n");
  await reader.cancel();
  await cancelled.promise;
});
