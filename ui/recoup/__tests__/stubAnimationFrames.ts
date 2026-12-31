import { vi } from "vitest";

export function stubAnimationFrames() {
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frames.set(++id, fn);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
  const tick = (...times: number[]) => {
    for (const time of times) {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(callback => callback(time));
    }
  };
  return { frames, tick };
}
