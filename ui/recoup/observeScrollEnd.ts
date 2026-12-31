/** Recycle offscreen cards only after the finger and the scrolling surface stop. */
export function observeScrollEnd(row: HTMLElement, onEnd: () => void) {
  if ("onscrollend" in window) {
    row.addEventListener("scrollend", onEnd);
    return;
  }

  // Older webviews can omit scroll events while the compositor is still moving.
  let touching = false;
  let frame = 0;
  const watch = () => {
    if (touching || frame) return;
    let previous = row.scrollLeft;
    let since: number | undefined;
    let unchanged = 0;
    const sample = (now: number) => {
      const current = row.scrollLeft;
      if (since === undefined || previous !== current) {
        since = now;
        unchanged = 0;
        previous = current;
      }
      if (++unchanged >= 4 && now - since >= 160) {
        frame = 0;
        onEnd();
      } else {
        frame = requestAnimationFrame(sample);
      }
    };
    frame = requestAnimationFrame(sample);
  };
  row.addEventListener(
    "touchstart",
    () => {
      touching = true;
      cancelAnimationFrame(frame);
      frame = 0;
    },
    { passive: true },
  );
  const release = (event: TouchEvent) => {
    touching = Boolean(event.touches?.length);
    watch();
  };
  row.addEventListener("touchend", release);
  row.addEventListener("touchcancel", release);
  row.addEventListener("scroll", watch, { passive: true });
}
