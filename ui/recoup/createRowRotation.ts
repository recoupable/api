/** Keep the pre-rotation snap point from pulling a resized row back after release. */
export function createRowRotation(row: HTMLElement, commitSelection: () => void) {
  let pending = false;
  let generation = 0;
  const suspend = () => {
    generation++;
    pending = true;
    row.style.scrollSnapType = "none";
  };
  const settle = () => {
    const current = generation;
    pending = false;
    commitSelection();
    // Only the latest rotation can restore snap after its first paint.
    const restore = () => {
      if (current === generation) row.style.scrollSnapType = "";
    };
    requestAnimationFrame(() => requestAnimationFrame(restore));
  };
  return { suspend, settle, isPending: () => pending };
}
