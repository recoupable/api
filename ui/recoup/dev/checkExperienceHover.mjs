import assert from "node:assert/strict";
import { checkFilmLaunch } from "./checkFilmLaunch.mjs";
import { alignmentTolerance } from "./mobileLayout.mjs";

const DISMISSAL_CHECK_MS = 250;

async function checkMediaReturn(card, panel) {
  const video = await card.locator("video").elementHandle();
  await card.hover();
  await panel.waitFor({ state: "visible" });
  assert.equal(await panel.locator("h3").textContent(), await card.getAttribute("aria-label"));
  assert.ok(await video.evaluate(el => el.closest(".experience-hover") !== null));
  await panel.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert.ok(await card.evaluate(el => document.activeElement === el), "Escape returns focus");
  // The pointer is still on the card. Dismissal must outlast the hover delay.
  await card.page().waitForTimeout(DISMISSAL_CHECK_MS);
  assert.equal(await panel.isVisible(), false);
  assert.ok(await video.evaluate(el => el.closest(".card")?.dataset.id === "film"));
  assert.equal(await card.locator("video").count(), 1);
}

async function checkWheel(app, panel) {
  const shift = await panel.evaluate(el => {
    const row = document.querySelector(".experience-row");
    const wheel = (target, deltaX) =>
      target.dispatchEvent(new WheelEvent("wheel", { deltaX, bubbles: true, cancelable: true }));
    const left = row.scrollLeft;
    const distance = 24;
    const first = wheel(el, distance);
    const second = wheel(document, distance);
    return { first, second, moved: row.scrollLeft - left, expected: distance * 2 };
  });
  assert.equal(shift.first || shift.second, false);
  assert.ok(Math.abs(shift.moved - shift.expected) < alignmentTolerance);
  assert.equal(await panel.isVisible(), false);
  assert.match(await app.page().locator("#received").innerText(), /No message received/);
}

export async function checkExperienceHover(app) {
  const card = app.locator('[data-id="film"]');
  const panel = app.locator(".experience-hover");
  await checkMediaReturn(card, panel);
  await app.page().mouse.move(0, 0);
  await card.hover();
  await panel.waitFor({ state: "visible" });
  await checkWheel(app, panel);
  await app.page().emulateMedia({ reducedMotion: "reduce" });
  await app.page().mouse.move(0, 0);
  await app.locator(".experience-row").first().press("Escape");
  await card.focus();
  await panel.waitFor({ state: "visible" });
  assert.equal(await panel.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  await checkFilmLaunch(app, () => panel.press("Enter"));
}
