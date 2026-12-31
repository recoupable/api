import type { ExperiencePreview } from "./createExperienceHover";

const HOVER_OPEN_MS = 90;
const HOVER_CLOSE_MS = 140;

type PreviewEvents = {
  preview: ExperiencePreview;
  show: (card: HTMLElement) => void;
  scheduleHide: () => void;
};

function bindCardPointer(container: HTMLElement, events: PreviewEvents) {
  const { preview, show, scheduleHide } = events;
  container.addEventListener("pointerover", event => {
    if (event.pointerType !== "mouse") return;
    const card = (event.target as HTMLElement).closest<HTMLElement>(".card");
    const from = event.relatedTarget as Node | null;
    if (!card || card === preview.current || card.contains(from)) return;
    // Removing a preview can expose the card beneath a stationary pointer.
    if (preview.panel.hidden && preview.panel.contains(from)) return;
    clearTimeout(preview.timer);
    preview.timer = setTimeout(() => show(card), HOVER_OPEN_MS);
  });
  container.addEventListener("pointerout", event => {
    const card = (event.target as HTMLElement).closest(".card");
    if (card && !card.contains(event.relatedTarget as Node | null)) scheduleHide();
  });
}

function bindCardFocus(container: HTMLElement, events: PreviewEvents) {
  container.addEventListener("focusin", event => {
    const card = (event.target as HTMLElement).closest<HTMLElement>(".card");
    if (card?.matches(":focus-visible") && !card.closest(".touch-scroll")) events.show(card);
  });
  container.addEventListener("focusout", event => {
    if (!events.preview.panel.contains(event.relatedTarget as Node | null)) events.scheduleHide();
  });
}

function bindPanel({ preview, scheduleHide }: PreviewEvents) {
  const { panel } = preview;
  const cancelTimer = () => clearTimeout(preview.timer);
  panel.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    panel.click();
  });
  panel.addEventListener("pointerenter", cancelTimer);
  panel.addEventListener("pointerleave", scheduleHide);
  panel.addEventListener("focusin", cancelTimer);
  panel.addEventListener("focusout", scheduleHide);
}

function bindDismissal(container: HTMLElement, preview: ExperiencePreview, hide: () => void) {
  container.addEventListener("pointerdown", hide);
  container.addEventListener("click", hide);
  document.addEventListener("scroll", hide, true);
  window.addEventListener("resize", hide);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    // Restore focus while the card is still current so focusin cannot reopen it.
    if (preview.panel.contains(document.activeElement)) {
      preview.current?.focus({ preventScroll: true });
    }
    hide();
  });
}

export function bindPreviewEvents(
  container: HTMLElement,
  preview: ExperiencePreview,
  show: (card: HTMLElement) => void,
  hide: () => void,
) {
  const scheduleHide = () => {
    clearTimeout(preview.timer);
    preview.timer = setTimeout(hide, HOVER_CLOSE_MS);
  };
  const events = { preview, show, scheduleHide };
  bindCardPointer(container, events);
  bindCardFocus(container, events);
  bindPanel(events);
  bindDismissal(container, preview, hide);
}
