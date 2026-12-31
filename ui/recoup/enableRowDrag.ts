const DRAG_THRESHOLD_PX = 6;
type Drag = { pointer: number | null; x: number; left: number; moved: boolean };

function startDrag(row: HTMLElement, drag: Drag, event: PointerEvent) {
  drag.moved = false;
  if (event.pointerType !== "mouse" || event.button !== 0) return;
  // Capture immediately, but keep normal clicks on the pressed card.
  const target = event.target as Element;
  target.setPointerCapture(event.pointerId);
  drag.pointer = event.pointerId;
  drag.x = event.clientX;
  drag.left = row.scrollLeft;
}

function moveRow(row: HTMLElement, drag: Drag, event: PointerEvent, recycle: () => void) {
  if (drag.pointer !== event.pointerId || !event.buttons) return;
  const distance = event.clientX - drag.x;
  if (!drag.moved) {
    if (Math.abs(distance) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    row.setPointerCapture(event.pointerId);
    row.classList.add("dragging");
  }
  row.scrollLeft = drag.left - distance;
  // Keep the pointer anchored across a loop boundary, including native rounding.
  const before = row.scrollLeft;
  recycle();
  drag.left += row.scrollLeft - before;
  event.preventDefault();
}

function suppressDragClick(row: HTMLElement, drag: Drag) {
  const suppress = (event: MouseEvent) => {
    if (!drag.moved) return;
    event.preventDefault();
    event.stopPropagation();
    drag.moved = false;
  };
  row.addEventListener("click", suppress, true);
}

/** Mouse dragging is explicit. The browser handles touch panning. */
export function enableRowDrag(row: HTMLElement, recycle: () => void) {
  const drag: Drag = { pointer: null, x: 0, left: 0, moved: false };
  row.addEventListener("pointerdown", event => startDrag(row, drag, event));
  row.addEventListener("pointermove", event => moveRow(row, drag, event, recycle));
  const end = (event: PointerEvent) => {
    if (drag.pointer !== event.pointerId) return;
    // The pressed element loses capture when the row takes over the drag.
    if (event.type === "lostpointercapture" && row.hasPointerCapture(event.pointerId)) return;
    drag.pointer = null;
    row.classList.remove("dragging");
  };
  row.addEventListener("pointerup", end);
  row.addEventListener("pointercancel", end);
  row.addEventListener("lostpointercapture", end);
  row.addEventListener("dragstart", event => event.preventDefault());
  suppressDragClick(row, drag);
}
