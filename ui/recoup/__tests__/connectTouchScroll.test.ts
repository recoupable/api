import { afterEach, expect, it, vi } from "vitest";
import { connectTouchScroll } from "../connectTouchScroll";
import { stubAnimationFrames } from "./stubAnimationFrames";

afterEach(() => {
  vi.unstubAllGlobals();
});

function watchRow(native = false) {
  vi.stubGlobal("window", native ? { onscrollend: null } : {});
  const clock = stubAnimationFrames();
  const row = Object.assign(new EventTarget(), { scrollLeft: 100, style: { scrollSnapType: "" } });
  const wrap = vi.fn();
  const resize = connectTouchScroll(row as unknown as HTMLElement, wrap);
  return { ...clock, row, wrap, resize };
}

it.each([true, false])(
  "keeps the rotated selection until the last finger lifts (native %s)",
  native => {
    const { row, wrap, resize, tick } = watchRow(native);
    row.dispatchEvent(new Event("touchstart"));
    resize();
    expect(row.style.scrollSnapType).toBe("none");
    row.dispatchEvent(new Event("scrollend"));
    row.dispatchEvent(Object.assign(new Event("touchend"), { touches: [{}] }));
    expect(wrap).not.toHaveBeenCalled();
    row.dispatchEvent(new Event("touchend"));
    expect(wrap).toHaveBeenCalledOnce();
    tick(16, 32);
    expect(row.style.scrollSnapType).toBe("");
  },
);

it("waits for stable frames after touch and momentum in older webviews", () => {
  const { row, wrap, tick, frames } = watchRow();
  row.dispatchEvent(new Event("touchstart"));
  row.dispatchEvent(new Event("scroll"));
  tick(0, 200, 220, 240);
  expect(wrap).not.toHaveBeenCalled();
  row.dispatchEvent(new Event("touchend"));
  tick(250);
  // The compositor can move the row without delivering another scroll event.
  row.scrollLeft += 30;
  tick(450, 650);
  expect(wrap).not.toHaveBeenCalled();
  tick(670, 690, 710);
  expect(wrap).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0);
});

it("cancels a pending wrap until all fingers lift, even after a touch is cancelled", () => {
  const { row, wrap, tick, frames } = watchRow();
  row.dispatchEvent(new Event("scroll"));
  tick(0, 60, 120);
  row.dispatchEvent(new Event("touchstart"));
  expect(frames.size).toBe(0);
  row.dispatchEvent(Object.assign(new Event("touchend"), { touches: [{}] }));
  row.dispatchEvent(new Event("scroll"));
  tick(200, 300, 400, 500);
  expect(wrap).not.toHaveBeenCalled();
  row.dispatchEvent(new Event("touchcancel"));
  tick(600, 620, 640, 660);
  expect(wrap).not.toHaveBeenCalled();
  tick(780);
  expect(wrap).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0);
});

it("ignores a width change when there is no finger on the row", () => {
  const { row, wrap, resize, frames } = watchRow(true);
  resize();
  expect(row.style.scrollSnapType).toBe("");
  expect(frames.size).toBe(0);
  row.dispatchEvent(new Event("scrollend"));
  expect(wrap).toHaveBeenCalledOnce();
});

it.each([{ frames: [] }, { frames: [20] }])(
  "waits a full paint after a second rotation (intervening frames $frames)",
  ({ frames }) => {
    const { row, tick, resize, wrap } = watchRow();
    row.dispatchEvent(new Event("touchstart"));
    resize();
    row.dispatchEvent(new Event("touchend"));
    tick(10);
    row.dispatchEvent(new Event("touchstart"));
    resize();
    tick(...frames);
    expect(row.style.scrollSnapType).toBe("none");
    row.dispatchEvent(new Event("touchcancel"));
    tick(30);
    expect(row.style.scrollSnapType).toBe("none");
    tick(40, 60, 240);
    expect(row.style.scrollSnapType).toBe("");
    expect(wrap).toHaveBeenCalledTimes(2);
  },
);
