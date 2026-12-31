import { App } from "@modelcontextprotocol/ext-apps";
import { afterEach, expect, it, vi } from "vitest";
import { createHostBridge } from "../createHostBridge";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps a standalone browser preview disconnected", async () => {
  const preview = {};
  vi.stubGlobal("window", Object.assign(preview, { parent: preview }));
  const connect = vi.spyOn(App.prototype, "connect");
  const status = { textContent: "" } as HTMLElement;
  const send = createHostBridge(status);

  expect(connect).not.toHaveBeenCalled();
  expect(status.textContent).toContain("Browser preview");
  await expect(send("film")).rejects.toThrow("connected plugin");
});

it("clears the connection reminder and blocks sends after the host rejects", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { parent: {} });
  vi.spyOn(App.prototype, "connect").mockRejectedValue(new Error("Host unavailable"));
  const status = { textContent: "" } as HTMLElement;
  const send = createHostBridge(status);

  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(status.textContent).toContain("Could not connect");
  await expect(send("film")).rejects.toThrow("connected plugin");
});
