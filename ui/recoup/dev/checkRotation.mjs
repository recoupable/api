import assert from "node:assert/strict";
import { alignmentTolerance, landscape } from "./mobileLayout.mjs";
import { resizeHost } from "./resizeHost.mjs";
import { waitForCard } from "./waitForCard.mjs";

function leadingCards(app) {
  return app.locator(".experience-section").evaluateAll(
    (sections, tolerance) =>
      sections.map(section => {
        const left = section.querySelector("h3").getBoundingClientRect().left;
        const aligned = card => Math.abs(card.getBoundingClientRect().left - left) < tolerance;
        return [...section.querySelectorAll(".card")].find(aligned)?.dataset.id;
      }),
    alignmentTolerance,
  );
}

export async function checkRotation(app) {
  await app.locator(".experience-row").first().press("ArrowRight");
  await waitForCard(app, "pack");
  const before = await leadingCards(app);
  assert.ok(before.length && before.every(Boolean), "Each row starts on an aligned card");
  await resizeHost(app, landscape);
  assert.deepEqual(await leadingCards(app), before);
}
