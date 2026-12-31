import { bindPreviewEvents } from "./bindPreviewEvents";
import { bindPreviewWheel } from "./bindPreviewWheel";
import { getGalleryInput } from "./getGalleryInput";
import { showExperiencePreview } from "./showExperiencePreview";

export type ExperiencePreview = {
  panel: HTMLElement;
  current: HTMLElement | null;
  timer?: ReturnType<typeof setTimeout>;
  video?: { source: HTMLVideoElement; home: Comment };
};

function createPanel() {
  const panel = document.createElement("div");
  panel.className = "experience-hover";
  panel.hidden = true;
  panel.setAttribute("role", "button");
  panel.tabIndex = 0;
  document.body.append(panel);
  return panel;
}

function hidePreview(preview: ExperiencePreview) {
  clearTimeout(preview.timer);
  preview.panel.getAnimations({ subtree: true }).forEach(animation => animation.cancel());
  if (preview.video) preview.video.home.replaceWith(preview.video.source);
  preview.video = undefined;
  preview.panel.hidden = true;
  preview.current = null;
}

/** The floating preview sits outside the scrolling row's clipping and edge mask. */
export function createExperienceHover(container: HTMLElement, openFeature: (id: string) => void) {
  const preview: ExperiencePreview = { panel: createPanel(), current: null };
  const hide = () => hidePreview(preview);
  const show = (card: HTMLElement) => {
    if (preview.current === card || !card.isConnected || !getGalleryInput().hover) return;
    if (container.querySelector(".dragging") || document.querySelector("dialog[open]")) return;
    hide();
    showExperiencePreview(preview, card);
  };
  preview.panel.onclick = () => {
    const id = preview.current?.dataset.id;
    hide();
    if (id) openFeature(id);
  };
  bindPreviewEvents(container, preview, show, hide);
  bindPreviewWheel(preview, hide);
  return hide;
}
