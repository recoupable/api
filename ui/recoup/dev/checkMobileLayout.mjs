import assert from "node:assert/strict";

function clippedCardIds(cards) {
  const clipped = card => {
    const rect = card.getBoundingClientRect();
    const title = card.querySelector(".card-title").getBoundingClientRect();
    const description = card.querySelector(".card-description").getBoundingClientRect();
    return (
      title.top < rect.top ||
      title.bottom >= description.top ||
      description.bottom > rect.bottom ||
      card.scrollWidth > card.clientWidth + 1 ||
      card.scrollHeight > card.clientHeight + 1
    );
  };
  return cards.filter(clipped).map(card => card.dataset.id);
}

export async function checkMobileLayout(app, clearance) {
  const heading = await app.locator("h1").boundingBox();
  assert.ok(heading.y >= clearance, `Headline starts under the header at ${heading.y}px`);
  assert.deepEqual(await app.locator(".card").evaluateAll(clippedCardIds), []);
  const fallback = app.locator('[data-id="film"] .art');
  assert.ok(await fallback.isVisible(), "Keep fallback art when video requests fail");
  assert.equal(await fallback.locator("strong").isVisible(), false, "Avoid a second title");
}
