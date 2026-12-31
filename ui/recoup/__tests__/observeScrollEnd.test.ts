import { afterEach, expect, it, vi } from "vitest";
import { observeScrollEnd } from "../observeScrollEnd";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("waits for stable frames after touch and momentum in older webviews", () => {
  vi.stubGlobal("window", {});
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frames.set(++id, fn);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
  const tick = (time: number) => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(callback => callback(time));
  };
  const row = Object.assign(new EventTarget(), { scrollLeft: 100 }) as HTMLElement;
  const wrap = vi.fn();
  observeScrollEnd(row, wrap);
  row.dispatchEvent(new Event("touchstart"));
  row.dispatchEvent(new Event("scroll"));
  tick(0);
  tick(200);
  tick(220);
  tick(240);
  expect(wrap).not.toHaveBeenCalled();
  row.dispatchEvent(new Event("touchend"));
  tick(250);
  // The compositor can move the row without delivering another scroll event.
  row.scrollLeft += 30;
  tick(450);
  tick(650);
  expect(wrap).not.toHaveBeenCalled();
  tick(670);
  tick(690);
  tick(710);
  expect(wrap).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0);
});
