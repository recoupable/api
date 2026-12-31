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
      stderr: "Can't parse JSON: token=secret\nsecond line",
      truncated: false,
    }));
    const home = await resolveSandboxHomeDirectory({ workingDirectory: "/w", exec } as never);
    const messages = error.mock.calls.map(([message]) => message);
    error.mockRestore();
    expect(home).toBe("/root");
    expect(exec).toHaveBeenCalledTimes(1);
    expect(messages).toEqual(["[sandbox] Could not read $HOME; using /root"]);
  });

  it("asks once and stays quiet when the command ran and failed", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const sandbox = fakeSandbox(async () => ({ success: false, stdout: "" }));
    const home = await resolveSandboxHomeDirectory(sandbox as never);
    const logged = error.mock.calls.length;
    error.mockRestore();
    expect(home).toBe("/root");
    expect(sandbox.exec).toHaveBeenCalledTimes(1);
    expect(logged).toBe(0);
  });
});
