import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";

test("Recoup in a mobile MCP host", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
  });
  // Exercise the bundled app and real host handshake without any external requests.
  await page.route("**/*", route => {
    const file = new URL(route.request().url()).pathname;
    return ["/host.html", "/host.js", "/preview.html"].includes(file)
      ? route.fulfill({ path: `ui/recoup${file}` })
      : route.abort();
  });
  const open = async query => {
    await page.goto(`https://recoup.test/host.html${query}`);
    const app = await (await page.waitForSelector("iframe")).contentFrame();
    await app.getByText("Choose an experience to start with your music.").waitFor();
    await app.evaluate(() => document.fonts.ready.then(() => true));
    return app;
  };

  const checkLayout = async (app, clearance) => {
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
  };
  const waitForPack = frame =>
    frame.waitForFunction(
      () => {
        const card = document.querySelector('[data-id="pack"]');
        const heading = card.closest("section").querySelector("h3");
        return (
          Math.abs(card.getBoundingClientRect().left - heading.getBoundingClientRect().left) < 2
        );
      },
      null,
      { timeout: 3000 },
    );

  const app = await open("?mobile");
  await t.test("the headline clears the host header and card text fits", () =>
    checkLayout(app, 132),
  );

  await t.test(
    "swiping keeps cards in place until release and only a tap starts a workflow",
    async () => {
      const row = app.locator(".experience-row").first();
      const { x, y, width, height } = await row.boundingBox();
      const session = await page.context().newCDPSession(page);
      const touch = (type, offset) =>
        session.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: type === "touchEnd" ? [] : [{ x: x + width * offset, y: y + height / 2 }],
        });
      const state = () =>
        row.evaluate(el => ({ first: el.firstElementChild.dataset.id, left: el.scrollLeft }));
      const start = await state();
      await touch("touchStart", 0.85);
      for (let i = 1; i <= 12; i++) await touch("touchMove", 0.85 - i * 0.05);
      // Hold beyond the midpoint, where the old loop reparented cards under the finger.
      await page.waitForTimeout(200);
      const held = await state();
      assert.ok(held.left > start.left + width / 2);
      assert.equal(held.first, start.first);
      await touch("touchEnd");
      await session.detach();
      await waitForPack(app);
      assert.match(await page.locator("#received").innerText(), /No message received/);
      await app.locator('[data-id="pack"]').tap();
      await page.locator("#received").filter({ hasText: "recoup-content-asset-pack" }).waitFor();
    },
  );

  await t.test("rotating the phone keeps every row on the same card", async () => {
    const rotated = await open("?mobile");
    await rotated.locator(".experience-row").first().press("ArrowRight");
    await waitForPack(rotated);
    const leadingCards = () =>
      rotated.locator(".experience-section").evaluateAll(sections =>
        sections.map(section => {
          const left = section.querySelector("h3").getBoundingClientRect().left;
          const aligned = card => Math.abs(card.getBoundingClientRect().left - left) < 2;
          return [...section.querySelectorAll(".card")].find(aligned)?.dataset.id;
        }),
      );
    const before = await leadingCards();
    await page.setViewportSize({ width: 852, height: 393 });
    await rotated.waitForFunction(() => innerWidth === 852);
    // Allow native re-snapping and the row's resize observer to finish.
    await rotated.evaluate(
      () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    assert.deepEqual(await leadingCards(), before);
  });

  await t.test(
    "a small phone without host insets keeps the hero and all copy visible",
    async () => {
      await page.setViewportSize({ width: 320, height: 640 });
      const narrow = await open("");
      await checkLayout(narrow, 112);
      const row = narrow.locator(".experience-row").first();
      await row.press("ArrowRight");
      await waitForPack(narrow);
      await narrow.locator('[data-id="pack"]').focus();
      assert.equal(await narrow.locator(".card:focus-visible").count(), 1);
      assert.equal(await narrow.locator(".experience-hover").isVisible(), false);
    },
  );
});
