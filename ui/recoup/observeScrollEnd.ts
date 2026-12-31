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
  const stop = () => {
    cancel?.();
    cancel = undefined;
  };
  const finish = () => {
    stop();
    onEnd();
  };
  const start = () => {
    cancel ??= sampleUntilStill(row, finish);
  };
  return { start, stop, finish };
}

// A native end during contact may be the last one. Recheck for momentum on release.
function trackScrollEnd(row: HTMLElement, onEnd: () => void) {
  const native = "onscrollend" in window;
  let deferred = false;
  const momentum = watchMomentum(row, () => {
    deferred = false;
    onEnd();
  });
  const receive = (paused: boolean) => {
    if (paused) deferred = true;
    else if (native) momentum.finish();
    else momentum.start();
  };
  const resume = (settled: boolean) => {
    if (settled) deferred = false;
    else if (!native || deferred) momentum.start();
  };
  return { event: native ? "scrollend" : "scroll", receive, pause: momentum.stop, resume };
}

/** Don't move cards while a finger is on the row. */
export function observeScrollEnd(row: HTMLElement, onEnd: () => void) {
  const events = trackScrollEnd(row, onEnd);
  let paused = false;
  row.addEventListener(events.event, () => events.receive(paused), { passive: true });
  const pause = () => {
    paused = true;
    events.pause();
  };
  const resume = ({ settled }: { settled: boolean }) => {
    paused = false;
    events.resume(settled);
  };
  return { pause, resume, isPaused: () => paused };
}
