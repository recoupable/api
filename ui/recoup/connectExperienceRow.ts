import { enableRowDrag } from "./enableRowDrag";
import { observeScrollEnd } from "./observeScrollEnd";

/** Maintain one offscreen card before the current selection in a looping row. */
export function connectExperienceRow(row: HTMLElement): ResizeObserver {
  const touch =
    navigator.maxTouchPoints > 0 || matchMedia("(hover: none), (any-pointer: coarse)").matches;
  row.classList.toggle("touch-scroll", touch);
  row.style.overflowAnchor = "none";
  let stride = 0;
  let width = 0;
  let nearest = 1;
  const measure = () => {
    const [first, second] = row.children as HTMLCollectionOf<HTMLElement>;
    const nextStride = second.offsetLeft - first.offsetLeft;
    width = row.clientWidth;
    if (nextStride <= 0 || nextStride === stride) return;
    // Native snapping may already have changed scrollLeft for the new width.
    const position = stride && !touch ? row.scrollLeft / stride : nearest;
    stride = nextStride;
    row.scrollLeft = stride * position;
    row.classList.add("has-more");
  };

  const wrapScroll = () => {
    // On rotation, scrollend can precede ResizeObserver.
    if (touch && width !== row.clientWidth) measure();
    if (!stride || row.scrollWidth - row.clientWidth < stride * 1.5) return 0;
    const start = row.scrollLeft;
    let position = start;
    while (position >= stride * 1.5) {
      row.append(row.firstElementChild!);
      position -= stride;
    }
    while (position < stride * 0.5) {
      row.prepend(row.lastElementChild!);
      position += stride;
    }
    nearest = 1;
    if (position !== row.scrollLeft) row.scrollLeft = position;
    return position - start;
  };

  enableRowDrag(row, wrapScroll);
  row.addEventListener("keydown", event => {
    if (event.target !== row || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    row.scrollLeft += event.key === "ArrowRight" ? stride : -stride;
    wrapScroll();
  });
  if (touch) {
    // Only remember positions measured at the old width until resize has run.
    row.addEventListener(
      "scroll",
      () => {
        if (stride && width === row.clientWidth) nearest = Math.round(row.scrollLeft / stride);
      },
      { passive: true },
    );
    observeScrollEnd(row, wrapScroll);
  } else {
    row.addEventListener("scroll", wrapScroll, { passive: true });
  }
  const observer = new ResizeObserver(measure);
  observer.observe(row);
  measure();
  return observer;
}
