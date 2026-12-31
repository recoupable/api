import type { ExperiencePreview } from "./createExperienceHover";
import { escapeHtml } from "./escapeHtml";
import features from "./features";

const VIEWPORT_GUTTER = 16;
const MAX_WIDTH = 500;
const EXPANSION_FACTOR = 1.35;
const RAISE_BY = 40;
const EXPAND_MS = 220;
const DETAILS_FADE_MS = 160;
const DETAILS_DELAY_MS = 40;

// Move the playing video, keeping its place so closing restores the same decoder.
function moveVideo(preview: ExperiencePreview, card: HTMLElement) {
  const source = card.querySelector("video");
  if (!source) return;
  const home = document.createComment("preview video home");
  source.replaceWith(home);
  preview.panel.querySelector(".hover-thumbnail")!.prepend(source);
  preview.video = { source, home };
}

function placePanel(panel: HTMLElement, rect: DOMRect) {
  const space = window.innerWidth - 2 * VIEWPORT_GUTTER;
  const width = Math.min(rect.width * EXPANSION_FACTOR, MAX_WIDTH, space);
  const centered = rect.left - (width - rect.width) / 2;
  const rightmost = window.innerWidth - width - VIEWPORT_GUTTER;
  panel.style.width = `${width}px`;
  panel.style.left = `${Math.max(VIEWPORT_GUTTER, Math.min(centered, rightmost))}px`;
  panel.hidden = false;
  const lowest = window.innerHeight - panel.offsetHeight - VIEWPORT_GUTTER;
  panel.style.top = `${Math.max(VIEWPORT_GUTTER, Math.min(rect.top - RAISE_BY, lowest))}px`;
}

function expandPanel(panel: HTMLElement, rect: DOMRect) {
  const expanded = panel.getBoundingClientRect();
  const scale = rect.width / expanded.width;
  const crop = Math.max(0, expanded.height - rect.height / scale);
  const radius = getComputedStyle(panel).borderTopLeftRadius;
  panel.animate(
    [
      {
        transform: `translate(${rect.left - expanded.left}px, ${rect.top - expanded.top}px) scale(${scale})`,
        clipPath: `inset(0 0 ${crop}px 0 round ${radius})`,
      },
      { transform: "none", clipPath: `inset(0 0 0 0 round ${radius})` },
    ],
    { duration: EXPAND_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
}

function revealDetails(panel: HTMLElement) {
  panel.querySelector<HTMLElement>(".hover-information")!.animate(
    [
      { opacity: 0, transform: "translateY(10px)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: DETAILS_FADE_MS, delay: DETAILS_DELAY_MS, fill: "backwards", easing: "ease-out" },
  );
}

export function showExperiencePreview(preview: ExperiencePreview, card: HTMLElement) {
  const feature = features.find(item => item.id === card.dataset.id);
  if (!feature) return;
  preview.current = card;
  const { panel } = preview;
  panel.setAttribute("aria-label", `Start ${feature.title}`);
  panel.innerHTML = `<div class="hover-thumbnail"><div class="hover-image-shade"></div><span class="hover-category">${escapeHtml(feature.category)}</span><h3>${escapeHtml(feature.title)}</h3></div><div class="hover-information"><p>${escapeHtml(feature.description)}</p></div>`;
  moveVideo(preview, card);
  const rect = card.getBoundingClientRect();
  placePanel(panel, rect);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  expandPanel(panel, rect);
  revealDetails(panel);
}
