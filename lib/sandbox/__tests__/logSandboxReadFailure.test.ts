import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APIError, StreamError } from "@vercel/sandbox";
import { logSandboxReadFailure } from "@/lib/sandbox/logSandboxReadFailure";

const SECRET = "Bearer sk-secret\nFAKE LOG LINE ---\nname: private";

describe("logSandboxReadFailure", () => {
  const error = vi.spyOn(console, "error");
  beforeEach(() => void error.mockReset().mockImplementation(() => {}));
  afterEach(() => error.mockReset());

  const logged = (failure: unknown) => {
    logSandboxReadFailure("readFile", failure);
    return error.mock.calls;
  };

  it("logs nothing for a missing file", () => {
    expect(logged(new Error("ENOENT: no such file or directory, stat '/x'"))).toEqual([]);
    expect(logged(new Error("Failed to read file: /x"))).toEqual([]);
  });

  it("logs the status and a numeric Retry-After", () => {
    const response = new Response("", { status: 429, headers: { "retry-after": "60" } });
    expect(logged({ response })).toEqual([
      ["[sandbox] Read failed: operation=readFile status=429 retry_after=60"],
    ]);
  });

  it.each([
    ["an oversized message", new Error(SECRET.repeat(100_000)), "none"],
    ["a stream error", new StreamError("closed", SECRET, "session"), "none"],
    ["a thrown string", SECRET, "none"],
    ["a thrown null", null, "none"],
    ["a status that is not a number", { response: { status: SECRET } }, "none"],
    [
      "a client error that quotes the reply",
      new APIError(new Response("", { status: 502 }), {
        message: `Can't parse JSON: ${SECRET}`,
        text: SECRET,
        json: { SECRET },
      }),
      "502",
    ],
    [
      "a Retry-After that is not a number of seconds",
      { response: new Response("", { status: 429, headers: { "retry-after": "sk-secret" } }) },
      "429",
    ],
  ])("never logs the content of %s", (_name, failure, status) => {
    expect(logged(failure)).toEqual([
      [`[sandbox] Read failed: operation=readFile status=${status}`],
    ]);
  });
});
