import { describe, it, expect, vi } from "vitest";
import { resolveSandboxHomeDirectory } from "@/lib/sandbox/resolveSandboxHomeDirectory";

function fakeSandbox(execImpl: () => Promise<{ success: boolean; stdout: string }>) {
  return {
    workingDirectory: "/workspace",
    exec: vi.fn(async () => {
      const result = await execImpl();
      return { ...result, exitCode: result.success ? 0 : 1, stderr: "", truncated: false };
    }),
  };
}

describe("resolveSandboxHomeDirectory", () => {
  it("returns the trimmed $HOME when probe succeeds", async () => {
    const sandbox = fakeSandbox(async () => ({ success: true, stdout: "/home/agent\n" }));
    expect(await resolveSandboxHomeDirectory(sandbox as never)).toBe("/home/agent");
  });

  it("falls back to /root when the probe fails", async () => {
    const sandbox = fakeSandbox(async () => ({ success: false, stdout: "" }));
    expect(await resolveSandboxHomeDirectory(sandbox as never)).toBe("/root");
  });

  it("falls back to /root when the probe returns an empty string", async () => {
    const sandbox = fakeSandbox(async () => ({ success: true, stdout: "   " }));
    expect(await resolveSandboxHomeDirectory(sandbox as never)).toBe("/root");
  });

  it("logs when the probe could not run, because /root is then a guess", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exec = vi.fn(async () => ({
      success: false,
      exitCode: null,
      stdout: "",
      stderr: "Status code 429 is not ok",
      truncated: false,
    }));
    const home = await resolveSandboxHomeDirectory({ workingDirectory: "/w", exec } as never);
    const messages = error.mock.calls.map(([message]) => message);
    error.mockRestore();
    expect(home).toBe("/root");
    expect(messages).toEqual([expect.stringContaining("Status code 429 is not ok")]);
  });

  it("tries again after the given waits only when the probe could not run", async () => {
    vi.useFakeTimers();
    const refused = { success: false, exitCode: null, stdout: "", stderr: "429", truncated: false };
    const found = { ...refused, success: true, exitCode: 0, stdout: "/home/agent" };
    const exec = vi.fn().mockResolvedValueOnce(refused).mockResolvedValue(found);
    const started = Date.now();
    const home = resolveSandboxHomeDirectory({ workingDirectory: "/w", exec } as never, [5, 15]);
    await vi.runAllTimersAsync();
    expect(await home).toBe("/home/agent");
    expect(Date.now() - started).toBe(5);
    expect(exec).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("does not try again when the first probe already took a long time", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exec = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 40_000));
      return { success: false, exitCode: null, stdout: "", stderr: "429", truncated: false };
    });
    const home = resolveSandboxHomeDirectory({ workingDirectory: "/w", exec } as never, [5, 15]);
    await vi.runAllTimersAsync();
    expect(await home).toBe("/root");
    expect(exec).toHaveBeenCalledTimes(1);
    error.mockRestore();
    vi.useRealTimers();
  });
});
