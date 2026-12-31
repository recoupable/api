import assert from "node:assert/strict";
import { landscape } from "./mobileLayout.mjs";
import { resizeHost } from "./resizeHost.mjs";
import { waitForCard } from "./waitForCard.mjs";

const SWIPE_STEPS = 12;
const SWIPE_FRACTION = 0.6;
const EDGE_MARGIN = 0.15;
const HOLD_MS = 200;
const SNAP_SETTLE_MS = 350;

function readRow(row) {
  return row.evaluate(el => ({ first: el.firstElementChild.dataset.id, left: el.scrollLeft }));
}

async function swipe(session, box, direction, whileHeld) {
  const from = direction > 0 ? 1 - EDGE_MARGIN : EDGE_MARGIN;
  const y = box.y + box.height / 2;
  const touch = (type, offset) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: [{ x: box.x + box.width * offset, y }],
    });
  await touch("touchStart", from);
  for (let step = 1; step <= SWIPE_STEPS; step++) {
    await touch("touchMove", from - direction * SWIPE_FRACTION * (step / SWIPE_STEPS));
  }
  await whileHeld();
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function checkSwipe({ app, row, session }, direction, id, rotate = false) {
  const start = await readRow(row);
  const box = await row.boundingBox();
  await swipe(session, box, direction, async () => {
    // Hold past the midpoint, where the old loop moved cards under the finger.
    await app.page().waitForTimeout(HOLD_MS);
    const held = await readRow(row);
    assert.ok((held.left - start.left) * direction > box.width / 2);
    assert.equal(held.first, start.first, "Cards moved before the finger lifted");
    if (rotate) {
      await resizeHost(app, landscape);
      assert.equal((await readRow(row)).first, start.first, "Card recycled before touch release");
    }
  });
  if (rotate) await app.page().waitForTimeout(SNAP_SETTLE_MS);
  await waitForCard(app, id);
  assert.equal(await row.evaluate(el => getComputedStyle(el).scrollSnapType), "x mandatory");
  assert.match(await app.page().locator("#received").innerText(), /No message received/);
}

// Real touch injection is a Chromium feature. Layout tests run on both engines.
export async function checkCardSwipes(app, rotateDuringSwipe = false) {
  const page = app.page();
  const row = app.locator(".experience-row").first();
  const session = await page.context().newCDPSession(page);
  const gesture = { app, row, session };
  try {
    await checkSwipe(gesture, 1, "pack", rotateDuringSwipe);
    if (rotateDuringSwipe) return;
    await checkSwipe(gesture, -1, "film");
    await checkSwipe(gesture, -1, "format");
    await checkSwipe(gesture, 1, "film");
    await app.locator('[data-id="film"]').tap();
    await page.locator("#received").filter({ hasText: "recoup-music-video" }).waitFor();
  } finally {
    await session.detach();
  }
}
