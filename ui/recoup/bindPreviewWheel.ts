import type { ExperiencePreview } from "./createExperienceHover";

const WHEEL_MOMENTUM_MS = 220;
const LINE_HEIGHT_PX = 16;

function horizontalDistance(event: WheelEvent) {
  if (event.ctrlKey) return 0;
  if (event.shiftKey && !event.deltaX) return event.deltaY;
  if (!event.shiftKey && Math.abs(event.deltaX) < Math.abs(event.deltaY)) return 0;
  return event.deltaX;
}

function wheelUnit(event: WheelEvent, row: HTMLElement) {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return LINE_HEIGHT_PX;
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return row.clientWidth;
  return 1;
}

/** Keep trackpad momentum in the same row after the floating preview closes. */
export function bindPreviewWheel(preview: ExperiencePreview, hide: () => void) {
  let lastRow: HTMLElement | null = null;
  let until = 0;
  const scroll = (event: WheelEvent) => {
    const distance = horizontalDistance(event);
    if (!distance) return;
    const overPanel = preview.panel.contains(event.target as Node);
    const row = overPanel ? preview.current?.closest<HTMLElement>(".experience-row") : lastRow;
    if (!overPanel && Date.now() >= until) return;
    if (!row?.isConnected || row.scrollWidth <= row.clientWidth) return;
    event.preventDefault();
    row.scrollLeft += distance * wheelUnit(event, row);
    hide();
    lastRow = row;
    until = Date.now() + WHEEL_MOMENTUM_MS;
  };
  document.addEventListener("wheel", scroll, { passive: false });
}
