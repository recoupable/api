const STABLE_FRAMES = 4;
const QUIET_PERIOD_MS = 160;

// Older webviews can omit scroll events while the compositor is still moving.
function sampleUntilStill(row: HTMLElement, done: () => void) {
  let position = row.scrollLeft;
  let since: number | undefined;
  let unchanged = 0;
  const sample = (now: number) => {
    if (since === undefined || position !== row.scrollLeft) {
      since = now;
      unchanged = 0;
      position = row.scrollLeft;
    }
    unchanged++;
    if (unchanged >= STABLE_FRAMES && now - since >= QUIET_PERIOD_MS) done();
    else frame = requestAnimationFrame(sample);
  };
  let frame = requestAnimationFrame(sample);
  return () => cancelAnimationFrame(frame);
}

function watchMomentum(row: HTMLElement, onEnd: () => void) {
  let cancel: (() => void) | undefined;
  const finish = () => {
    cancel = undefined;
    onEnd();
  };
  return {
    start() {
      cancel ??= sampleUntilStill(row, finish);
    },
    stop() {
      cancel?.();
      cancel = undefined;
    },
  };
}

/** Pause during touch contact, when even native scrollend can be premature. */
export function observeScrollEnd(row: HTMLElement, onEnd: () => void) {
  const fallback = "onscrollend" in window ? undefined : watchMomentum(row, onEnd);
  const settle = fallback?.start ?? onEnd;
  let paused = false;
  const onScroll = () => {
    if (!paused) settle();
  };
  row.addEventListener(fallback ? "scroll" : "scrollend", onScroll, { passive: true });
  const pause = () => {
    paused = true;
    fallback?.stop();
  };
  const resume = ({ settled }: { settled: boolean }) => {
    paused = false;
    if (!settled) fallback?.start();
  };
  return { pause, resume, isPaused: () => paused };
}
