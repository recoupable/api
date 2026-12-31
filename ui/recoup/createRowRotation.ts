/** Keep the pre-rotation snap point from pulling a resized row back after release. */
export function createRowRotation(row: HTMLElement, commitSelection: () => void) {
  let pending = false;
  const suspend = () => {
    pending = true;
    row.style.scrollSnapType = "none";
  };
  const restore = () => {
    if (!pending) row.style.scrollSnapType = "";
  };
  const settle = () => {
    pending = false;
    commitSelection();
    // Give the new position one paint before restoring native snap.
    requestAnimationFrame(() => requestAnimationFrame(restore));
  };
  return { suspend, settle, isPending: () => pending };
}
