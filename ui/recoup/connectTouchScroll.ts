import { createRowRotation } from "./createRowRotation";
import { observeScrollEnd } from "./observeScrollEnd";

/** Coordinate touch contact with scrolling and rotation when the row width changes. */
export function connectTouchScroll(row: HTMLElement, recycle: () => void) {
  const scroll = observeScrollEnd(row, recycle);
  const rotation = createRowRotation(row, recycle);
  const end = (event: TouchEvent) => {
    if (event.touches?.length || !scroll.isPaused()) return;
    const rotated = rotation.isPending();
    if (rotated) rotation.settle();
    scroll.resume({ settled: rotated });
  };
  row.addEventListener("touchstart", scroll.pause, { passive: true });
  row.addEventListener("touchend", end);
  row.addEventListener("touchcancel", end);
  return () => {
    if (scroll.isPaused()) rotation.suspend();
  };
}
