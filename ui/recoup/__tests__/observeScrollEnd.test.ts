import { afterEach, expect, it, vi } from "vitest";
import { observeScrollEnd } from "../observeScrollEnd";
import { stubAnimationFrames } from "./stubAnimationFrames";

afterEach(() => {
  vi.unstubAllGlobals();
});

function watchNativeScroll() {
  vi.stubGlobal("window", { onscrollend: null });
  const clock = stubAnimationFrames();
  const row = Object.assign(new EventTarget(), { scrollLeft: 100 });
  const wrap = vi.fn();
  const observer = observeScrollEnd(row as unknown as HTMLElement, wrap);
  const end = () => row.dispatchEvent(new Event("scrollend"));
  return { ...clock, ...observer, row, wrap, end };
}

it("replays a native end received during contact once the released row stops moving", () => {
  const { pause, resume, end, tick, row, wrap, frames } = watchNativeScroll();
  pause();
  end();
  tick(0, 200, 300, 400);
  expect(wrap).not.toHaveBeenCalled();
  resume({ settled: false });
  tick(410);
  row.scrollLeft += 35;
  tick(600, 620, 640, 660);
  expect(wrap).not.toHaveBeenCalled();
  tick(780);
  expect(wrap).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0);
});

it("lets a later native end cancel the deferred wrap", () => {
  const { pause, resume, end, tick, frames, wrap } = watchNativeScroll();
  pause();
  end();
  resume({ settled: false });
  tick(10);
  expect(frames.size).toBe(1);
  end();
  expect(frames.size).toBe(0);
  tick(20, 40, 60, 280);
  expect(wrap).toHaveBeenCalledOnce();
});

it("keeps a deferred end through a second touch but consumes it on rotation", () => {
  const { pause, resume, end, tick, wrap } = watchNativeScroll();
  pause();
  end();
  resume({ settled: false });
  tick(0);
  pause();
  tick(20, 40, 60, 240);
  expect(wrap).not.toHaveBeenCalled();
  resume({ settled: false });
  tick(260, 280, 300, 500);
  expect(wrap).toHaveBeenCalledOnce();
  pause();
  end();
  resume({ settled: true });
  tick(600, 620, 640, 880);
  expect(wrap).toHaveBeenCalledOnce();
});
