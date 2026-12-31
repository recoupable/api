/** Keep the pointer's origin in sync when a mouse drag crosses the loop. */
export function enableRowDrag(row: HTMLElement, wrapScroll: () => number) {
  let originX = 0;
  let originScroll = 0;
  let activePointer: number | null = null;
  let dragged = false;
  row.addEventListener("pointerdown", event => {
    dragged = false;
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    activePointer = event.pointerId;
    originX = event.clientX;
    originScroll = row.scrollLeft;
  });
  row.addEventListener("pointermove", event => {
    if (activePointer !== event.pointerId || !event.buttons) return;
    const distance = event.clientX - originX;
    if (!dragged && Math.abs(distance) < 6) return;
    dragged = true;
    row.setPointerCapture(event.pointerId);
    row.classList.add("dragging");
    row.scrollLeft = originScroll - distance;
    originScroll += wrapScroll();
    event.preventDefault();
  });
  const endDrag = () => {
    activePointer = null;
    row.classList.remove("dragging");
  };
  row.addEventListener("pointerup", endDrag);
  row.addEventListener("pointercancel", endDrag);
  row.addEventListener("lostpointercapture", endDrag);
  row.addEventListener(
    "click",
    event => {
      if (!dragged) return;
      event.preventDefault();
      event.stopPropagation();
      dragged = false;
    },
    true,
  );
  row.addEventListener("dragstart", event => event.preventDefault());
}
