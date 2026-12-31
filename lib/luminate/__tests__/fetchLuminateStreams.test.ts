import { beforeEach, describe, expect, it, vi } from "vitest";
import { FatalError, RetryableError } from "workflow";
import { fetchLuminateStreams } from "../fetchLuminateStreams";

const input = { isrc: "USAAA2400001", since: "2026-09-01", until: "2026-09-02" };
beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubEnv("LUMINATE_API_KEY", "test-key");
  vi.stubEnv("LUMINATE_USERNAME", "test-name");
  vi.stubEnv("LUMINATE_PASSWORD", "test-password");
});
describe("fetchLuminateStreams", () => {
  it("authenticates and reads a bounded worldwide daily series by ISRC", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ access_token: "private-token", expires_in: 86400 }))
      .mockResolvedValueOnce(
        Response.json({
          id: "MR-test",
          isrc: input.isrc,
          location: "AA",
          start_date: input.since,
          end_date: input.until,
          metrics: [
            {
              name: "Streams",
              value: [{ name: "total", value: [{ date: input.since, value: 2 }] }],
            },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetcher);
    const result = await fetchLuminateStreams(input);
    expect(fetcher.mock.calls[1][0]).toContain("id_type=isrc");
    expect(fetcher.mock.calls[1][0]).toContain("aggregate_interval=day");
    expect(new URL(fetcher.mock.calls[1][0]).searchParams.get("location")).toBe("AA");
    expect(new URL(fetcher.mock.calls[1][0]).searchParams.get("start_date")).toBe(input.since);
    expect(new URL(fetcher.mock.calls[1][0]).searchParams.get("end_date")).toBe(input.until);
    expect(result?.days[0].streams).toBe(2);
    expect(JSON.stringify(result)).not.toContain("private-token");
  });
  it("returns unavailable for a missing recording, never zero", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ access_token: "t" }))
        .mockResolvedValueOnce(new Response(null, { status: 404 })),
    );
    expect(await fetchLuminateStreams(input)).toBeNull();
  });
  it("tries one fresh token before reporting a repeated recording 401", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ access_token: "first" }))
      .mockResolvedValueOnce(new Response("private body", { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access_token: "second" }))
      .mockResolvedValueOnce(new Response("private body", { status: 401 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(fetchLuminateStreams(input)).rejects.toThrow(
      /^Luminate recording unavailable \(HTTP 401\)$/,
    );
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(fetcher.mock.calls[3][1].headers.authorization).toBe("second");
  });
  it.each([429, 503])("retries recording HTTP %i after successful login", async status => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ access_token: "t" }))
      .mockResolvedValueOnce(new Response("private body", { status }));
    vi.stubGlobal("fetch", fetcher);
    await expect(fetchLuminateStreams(input)).rejects.toBeInstanceOf(RetryableError);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][0]).toContain(`/musical_recordings/${input.isrc}?`);
  });
  it.each([401, 403])("stops on login HTTP %i without exposing the body", async status => {
    const fetcher = vi.fn().mockResolvedValue(new Response("private-password", { status }));
    vi.stubGlobal("fetch", fetcher);
    const request = fetchLuminateStreams(input);
    await expect(request).rejects.toBeInstanceOf(FatalError);
    await expect(request).rejects.toHaveProperty(
      "message",
      `Luminate authentication unavailable (HTTP ${status})`,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("rejects invalid identifiers before sending credentials", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    await expect(fetchLuminateStreams({ ...input, isrc: "../evil" })).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
  });
});
