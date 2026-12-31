import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, webkit } from "playwright";
import { checkCardSwipes } from "./checkCardSwipes.mjs";
import { openMobileHost } from "./openMobileHost.mjs";
import { waitForCard } from "./waitForCard.mjs";

async function checkLayout(app, clearance) {
  const heading = await app.locator("h1").boundingBox();
  assert.ok(heading.y >= clearance, `Headline starts under the header at ${heading.y}px`);
  const clipped = await app.locator(".card").evaluateAll(cards =>
    cards
      .filter(card => {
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
      })
      .map(card => card.dataset.id),
  );
  assert.deepEqual(clipped, []);
  const fallback = app.locator('[data-id="film"] .art');
  assert.ok(await fallback.isVisible(), "Keep fallback art when video requests fail");
  assert.equal(await fallback.locator("strong").isVisible(), false, "Avoid a second title");
}

async function checkRotation(app) {
  await app.locator(".experience-row").first().press("ArrowRight");
  await waitForCard(app, "pack");
  const leadingCards = () =>
    app.locator(".experience-section").evaluateAll(sections =>
      sections.map(section => {
        const left = section.querySelector("h3").getBoundingClientRect().left;
        const aligned = card => Math.abs(card.getBoundingClientRect().left - left) < 2;
        return [...section.querySelectorAll(".card")].find(aligned)?.dataset.id;
      }),
    );
  const before = await leadingCards();
  await app.page().setViewportSize({ width: 852, height: 393 });
  await app.waitForFunction(() => innerWidth === 852);
  await app.evaluate(
    () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  assert.deepEqual(await leadingCards(), before);
}

for (const engine of [chromium, webkit]) {
  test(`Recoup in a mobile MCP host (${engine.name()})`, async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const run = (title, check, options) =>
      t.test(title, async t => {
        const app = await openMobileHost(browser, options);
        t.after(() => app.page().close());
        await check(app);
      });
    await run("the hero clears the mobile header and every card fits", app =>
      checkLayout(app, 132),
    );
    await run("rotation keeps every row on the same card", checkRotation);
    await run(
      "landscape keeps rows inside both side insets",
      async app => {
        const bounds = await app.locator(".experience-section").first().boundingBox();
        assert.ok(bounds.x >= 64 && bounds.x + bounds.width <= 852 - 56);
      },
      { width: 852, height: 393 },
    );
    await run(
      "a small phone without insets keeps the hero and card text visible",
      app => checkLayout(app, 112),
      { width: 320, query: "" },
    );
    await run("touch cards do not open a duplicate preview on focus", async app => {
      await app.locator(".experience-row").first().press("ArrowRight");
      await waitForCard(app, "pack");
      await app.locator('[data-id="pack"]').focus();
      assert.equal(await app.locator(".experience-hover").isVisible(), false);
    });
    if (engine === chromium) {
      await run("both swipe directions loop and only taps send", checkCardSwipes);
      await run("a touchscreen laptop also waits for the gesture to finish", checkCardSwipes, {
        hybrid: true,
      });
      await run("rotation mid-swipe keeps the nearest card", app => checkCardSwipes(app, true));
    }
  });
}
