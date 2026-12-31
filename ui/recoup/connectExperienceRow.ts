import { enableRowDrag } from "./enableRowDrag";
import { observeScrollEnd } from "./observeScrollEnd";

const LEADING_SLOT = 1; // Keep one card just before the viewport.
const MIN_OVERFLOW_IN_CARDS = LEADING_SLOT + 0.5;
type RowLayout = { touch: boolean; stride: number; width: number; nearest: number };

function supportsTouch() {
  return (
    navigator.maxTouchPoints > 0 ||
    matchMedia("(hover: none), (pointer: coarse), (any-pointer: coarse)").matches
  );
}

function measureRow(row: HTMLElement, layout: RowLayout) {
  const [first, second] = row.children as HTMLCollectionOf<HTMLElement>;
  const stride = second.offsetLeft - first.offsetLeft;
  layout.width = row.clientWidth;
  if (stride <= 0 || stride === layout.stride) return;
  // Native snapping may already have changed scrollLeft for the new width.
  const slot = layout.stride && !layout.touch ? row.scrollLeft / layout.stride : layout.nearest;
  layout.stride = stride;
  row.scrollLeft = stride * slot;
  row.classList.add("has-more");
}

function recycleCards(row: HTMLElement, layout: RowLayout) {
  // On rotation, scrollend can precede ResizeObserver.
  if (layout.touch && layout.width !== row.clientWidth) measureRow(row, layout);
  const { stride } = layout;
  if (!stride || row.scrollWidth - row.clientWidth < stride * MIN_OVERFLOW_IN_CARDS) return;
  const start = row.scrollLeft;
  const count = Math.round(start / stride) - LEADING_SLOT;
  const position = start - count * stride;
  for (let i = 0; i < Math.abs(count); i++) {
    if (count > 0) row.append(row.firstElementChild!);
    else row.prepend(row.lastElementChild!);
  }
  layout.nearest = LEADING_SLOT;
  if (position !== row.scrollLeft) row.scrollLeft = position;
}

function listenForScroll(row: HTMLElement, layout: RowLayout, recycle: () => void) {
  if (!layout.touch) {
    row.addEventListener("scroll", recycle, { passive: true });
    return;
  }
  const rememberSlot = () => {
    if (layout.stride && layout.width === row.clientWidth) {
      layout.nearest = Math.round(row.scrollLeft / layout.stride);
    }
  };
  row.addEventListener("scroll", rememberSlot, { passive: true });
  return observeScrollEnd(row, recycle);
}

function enableRowKeys(row: HTMLElement, layout: RowLayout, recycle: () => void) {
  row.addEventListener("keydown", event => {
    if (event.target !== row || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    row.scrollLeft += event.key === "ArrowRight" ? layout.stride : -layout.stride;
    recycle();
  });
}

/** Use the same touch capability for the card layout and scroll handling. */
export function connectExperienceRow(row: HTMLElement): ResizeObserver | undefined {
  const layout = { touch: supportsTouch(), stride: 0, width: 0, nearest: LEADING_SLOT };
  row.classList.toggle("touch-scroll", layout.touch);
  if (row.childElementCount < 2) return;
  const recycle = () => recycleCards(row, layout);
  row.style.overflowAnchor = "none";
  enableRowDrag(row, recycle);
  enableRowKeys(row, layout, recycle);
  const onWidthChange = listenForScroll(row, layout, recycle);
  const measure = () => {
    if (layout.width !== row.clientWidth) onWidthChange?.();
    measureRow(row, layout);
  };
  const observer = new ResizeObserver(measure);
  observer.observe(row);
  measure();
  return observer;
}
