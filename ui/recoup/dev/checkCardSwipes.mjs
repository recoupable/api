import assert from "node:assert/strict";
import { waitForCard } from "./waitForCard.mjs";

// Real touch injection is a Chromium feature. Layout tests run on both engines.
export async function checkCardSwipes(app, rotateDuringSwipe = false) {
  const page = app.page();
  const row = app.locator(".experience-row").first();
  const { x, y, width, height } = await row.boundingBox();
  const session = await page.context().newCDPSession(page);
  const state = () =>
    row.evaluate(el => ({
      first: el.firstElementChild.dataset.id,
      left: el.scrollLeft,
    }));
  const touch = (type, offset) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x: x + width * offset, y: y + height / 2 }],
    });
  const swipe = async (direction, id) => {
    const start = await state();
    const from = direction > 0 ? 0.85 : 0.15;
    await touch("touchStart", from);
    for (let i = 1; i <= 12; i++) await touch("touchMove", from - direction * i * 0.05);
    // Hold past the midpoint, where the old loop moved cards under the finger.
    await page.waitForTimeout(200);
    const held = await state();
    assert.ok((held.left - start.left) * direction > width / 2);
    assert.equal(held.first, start.first);
    if (rotateDuringSwipe) {
      await page.setViewportSize({ width: 852, height: 393 });
      await app.waitForFunction(() => innerWidth === 852);
    }
    await touch("touchEnd");
    await waitForCard(app, id);
    assert.match(await page.locator("#received").innerText(), /No message received/);
  };
  try {
    await swipe(1, "pack");
    if (rotateDuringSwipe) return;
    await swipe(-1, "film");
    await swipe(-1, "format");
    await swipe(1, "film");
    await app.locator('[data-id="film"]').tap();
    await page.locator("#received").filter({ hasText: "recoup-music-video" }).waitFor();
  } finally {
    await session.detach();
  }
}
