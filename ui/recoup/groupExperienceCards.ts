import features from "./features";
import { connectExperienceRow } from "./connectExperienceRow";

let rowObservers: ResizeObserver[] = [];
/** Group rendered cards without replacing their buttons or dialog behavior. */
export function groupExperienceCards(container: HTMLElement) {
  rowObservers.forEach(observer => observer.disconnect());
  rowObservers = [];
  const sections = [
    ["Create", "Create content"],
    ["Promote", "Promote your music"],
    ["Discover", "Discover opportunities"],
    ["Catalog", "Understand your catalog"],
  ];
  const buttons = [...container.querySelectorAll<HTMLElement>(".card")];
  if (!buttons.length) return;
  for (const [category, title] of sections) {
    const matching = buttons.filter(button =>
      features.some(feature => feature.id === button.dataset.id && feature.category === category),
    );
    if (!matching.length) continue;
    const section = document.createElement("section");
    section.className = "experience-section";
    section.setAttribute("aria-labelledby", `section-${category}`);
    section.innerHTML = `<div class="section-heading"><h3 id="section-${category}">${title}</h3></div><div class="experience-row" tabindex="0" role="region" aria-label="${title}"></div>`;
    const row = section.querySelector<HTMLElement>(".experience-row")!;
    const looping = matching.length > 1;
    matching.forEach(button => row.append(button));
    // One node per workflow. Keep one offscreen card before the viewport.
    if (looping) row.prepend(matching[matching.length - 1]);
    container.append(section);
    if (looping) rowObservers.push(connectExperienceRow(row));
  }
}
