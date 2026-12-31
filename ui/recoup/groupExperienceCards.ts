import features from "./features";
import { connectExperienceRow } from "./connectExperienceRow";

const sections = [
  ["Create", "Create content"],
  ["Promote", "Promote your music"],
  ["Discover", "Discover opportunities"],
  ["Catalog", "Understand your catalog"],
];
let rowObservers: ResizeObserver[] = [];

function appendSection(
  container: HTMLElement,
  category: string,
  title: string,
  cards: HTMLElement[],
) {
  const section = document.createElement("section");
  section.className = "experience-section";
  section.setAttribute("aria-labelledby", `section-${category}`);
  section.innerHTML = `<div class="section-heading"><h3 id="section-${category}">${title}</h3></div><div class="experience-row" tabindex="0" role="region" aria-label="${title}"></div>`;
  const row = section.querySelector<HTMLElement>(".experience-row")!;
  row.append(...cards);
  // Keep one offscreen card before the viewport without duplicating it.
  if (cards.length > 1) row.prepend(cards[cards.length - 1]);
  container.append(section);
  const observer = connectExperienceRow(row);
  if (observer) rowObservers.push(observer);
}

/** Group rendered cards without replacing their buttons or dialog behavior. */
export function groupExperienceCards(container: HTMLElement) {
  rowObservers.forEach(observer => observer.disconnect());
  rowObservers = [];
  const buttons = [...container.querySelectorAll<HTMLElement>(".card")];
  if (!buttons.length) return;
  for (const [category, title] of sections) {
    const matching = buttons.filter(button =>
      features.some(feature => feature.id === button.dataset.id && feature.category === category),
    );
    if (matching.length) appendSection(container, category, title, matching);
  }
}
