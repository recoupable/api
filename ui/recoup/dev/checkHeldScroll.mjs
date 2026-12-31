import assert from "node:assert/strict";
import { waitForCard } from "./waitForCard.mjs";

// Simulate contact while the browser performs a real scroll and dispatches scrollend.
function scrollWhileHeld(row, direction) {
  const stride = row.children[1].offsetLeft - row.children[0].offsetLeft;
  delete row.dataset.heldEnd;
  row.addEventListener(
    "scrollend",
    () => {
      row.dataset.heldEnd = "true";
    },
    { once: true },
  );
  row.dispatchEvent(new Event("touchstart"));
  row.scrollLeft += direction * stride;
}

export async function checkHeldScroll(app) {
  const row = app.locator(".experience-row").first();
  const cases = [
    { from: "film", to: "pack", direction: 1, release: "touchend" },
    { from: "pack", to: "film", direction: -1, release: "touchcancel" },
  ];
  for (const { from, to, direction, release } of cases) {
    await waitForCard(app, from);
    await row.evaluate(scrollWhileHeld, direction);
    await app.locator(".experience-row[data-held-end]").waitFor({ state: "attached" });
    assert.equal(await row.evaluate(el => el.children[1].dataset.id), from);
    await row.evaluate((el, event) => el.dispatchEvent(new Event(event)), release);
    await waitForCard(app, to);
  }
  assert.match(await app.page().locator("#received").innerText(), /No message received/);
}
