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

type Contact = { active: boolean; resized: boolean };

function trackContact(row: HTMLElement, contact: Contact, press: () => void, release: () => void) {
  const begin = () => {
    contact.active = true;
    press();
  };
  const finish = (event: TouchEvent) => {
    if (event.touches?.length || !contact.active) return;
    contact.active = false;
    release();
  };
  row.addEventListener("touchstart", begin, { passive: true });
  row.addEventListener("touchend", finish);
  row.addEventListener("touchcancel", finish);
}

function settleRotation(row: HTMLElement, contact: Contact, onEnd: () => void) {
  contact.resized = false;
  onEnd();
  // Let the new card position reach the compositor before restoring native snap.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (!contact.resized) row.style.scrollSnapType = "";
    }),
  );
}

/** Return a resize hook so the old snap target cannot override the new selection. */
export function observeScrollEnd(row: HTMLElement, onEnd: () => void) {
  const contact = { active: false, resized: false };
  const fallback = "onscrollend" in window ? undefined : watchMomentum(row, onEnd);
  const release = () => {
    if (contact.resized) settleRotation(row, contact, onEnd);
    else fallback?.start();
  };
  trackContact(row, contact, () => fallback?.stop(), release);
  const settle = fallback?.start ?? onEnd;
  const onScroll = () => {
    if (!contact.active) settle();
  };
  row.addEventListener(fallback ? "scroll" : "scrollend", onScroll, { passive: true });
  return () => {
    if (!contact.active) return;
    contact.resized = true;
    row.style.scrollSnapType = "none";
  };
}
