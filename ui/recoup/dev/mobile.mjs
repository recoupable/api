import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, webkit } from "playwright";
import { checkCardSwipes } from "./checkCardSwipes.mjs";
import { checkExperienceHover } from "./checkExperienceHover.mjs";
import { checkHeldScroll } from "./checkHeldScroll.mjs";
import { checkMobileLayout } from "./checkMobileLayout.mjs";
import { checkMouseDrag } from "./checkMouseDrag.mjs";
import { checkRotation } from "./checkRotation.mjs";
import {
  compact,
  fallbackHeaderHeight,
  landscape,
  landscapeInsets,
  laptop,
  portraitInsets,
} from "./mobileLayout.mjs";
import { openMobileHost } from "./openMobileHost.mjs";
import { waitForCard } from "./waitForCard.mjs";

async function checkLandscape(app) {
  const bounds = await app.locator(".experience-section").first().boundingBox();
  assert.ok(bounds.x >= landscapeInsets.left);
  assert.ok(bounds.x + bounds.width <= landscape.width - landscapeInsets.right);
}

async function checkFocus(app) {
  await app.locator(".experience-row").first().press("ArrowRight");
  await waitForCard(app, "pack");
  const card = app.locator('[data-id="pack"]');
  await card.focus();
  assert.equal(await app.locator(".card:focus-visible").count(), 1);
  assert.equal(await card.evaluate(el => el === document.activeElement), true);
  assert.equal(await app.locator(".experience-hover").isVisible(), false);
}

async function runLayoutTests(run) {
  await run("the hero clears the mobile header and every card fits", app =>
    checkMobileLayout(app, portraitInsets.top),
  );
  await run("rotation keeps every row on the same card", checkRotation);
  await run("native scrollend during contact waits for release or cancellation", checkHeldScroll);
  await run("landscape keeps rows inside both side insets", checkLandscape, {
    viewport: landscape,
  });
  await run(
    "a small phone without insets keeps the hero and card text visible",
    app => checkMobileLayout(app, fallbackHeaderHeight),
    { viewport: compact, query: "" },
  );
  await run("touch cards do not open a duplicate preview on focus", checkFocus);
}

async function runLaptopTests(run) {
  const options = { viewport: laptop, query: "", hasTouch: false };
  await run("preview media, wheel and keyboard", checkExperienceHover, options);
  await run("edge drags follow the mouse and leave clicks usable", checkMouseDrag, options);
  await run(
    "touch laptops with a fine primary pointer show card descriptions",
    async app => {
      const copy = app.locator('[data-id="film"] .card-description');
      assert.equal(await copy.evaluate(el => getComputedStyle(el).opacity), "1");
      await checkFocus(app);
    },
    { ...options, hybrid: true },
  );
}

async function runTouchTests(run) {
  await run("both swipe directions loop and only taps send", checkCardSwipes);
  await run("a touchscreen laptop also waits for the gesture to finish", checkCardSwipes, {
    hybrid: true,
  });
  await run("rotation mid-swipe keeps the nearest card", app => checkCardSwipes(app, true));
  await run(
    "rotation before release also works without native scrollend",
    async app => {
      assert.equal(await app.evaluate(() => "onscrollend" in window), false);
      await checkCardSwipes(app, true);
    },
    { legacyScroll: true },
  );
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
    await runLayoutTests(run);
    await runLaptopTests(run);
    if (engine === chromium) await runTouchTests(run);
  });
}
