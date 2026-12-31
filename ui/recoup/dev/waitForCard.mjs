import { alignmentTolerance } from "./mobileLayout.mjs";

/** Wait for both the visible snap point and the offscreen recycling to settle. */
export async function waitForCard(app, id) {
  await app.waitForFunction(
    ({ id, tolerance }) => {
      const card = document.querySelector(`[data-id="${id}"]`);
      const heading = card.closest("section").querySelector("h3");
      return (
        card.parentElement.children[1] === card &&
        Math.abs(card.getBoundingClientRect().left - heading.getBoundingClientRect().left) <
          tolerance
      );
    },
    { id, tolerance: alignmentTolerance },
  );
}
