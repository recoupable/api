import assert from "node:assert/strict";
import { alignmentTolerance } from "./mobileLayout.mjs";

async function dragAcrossEdge(row, mouse) {
  const { x, y, height } = await row.boundingBox();
  const start = x + 1;
  const center = y + height / 2;
  const distance = 32;
  const left = () => row.evaluate(el => el.scrollLeft);
  const before = await left();
  await mouse.move(start, center);
  await mouse.down();
  await mouse.move(x - 1, center);
  await mouse.move(start - distance, center);
  await mouse.up();
  const delta = (await left()) - before;
  assert.ok(Math.abs(delta - distance) < alignmentTolerance, `Edge drag moved ${delta}px`);
}

// Each stop measures both which card leads and how far it has moved.
const dragStops = [
  { distance: 0.65, card: "pack", offset: 0.65 },
  { distance: 0.92, card: "pack", offset: 0.92 },
  { distance: 0.32, card: "film", offset: 1.32 },
];

async function assertDragPosition(row, stride, stop) {
  const { left, first } = await row.evaluate(el => ({
    left: el.scrollLeft,
    first: el.children[1].dataset.id,
  }));
  assert.equal(first, stop.card);
  assert.ok(
    Math.abs(left - stride * stop.offset) < alignmentTolerance,
    `Card shifted at ${stop.distance} strides`,
  );
}

async function dragAcrossLoop(row, mouse) {
  const { x, y, width, height } = await row.boundingBox();
  const stride = await row.evaluate(el => el.children[1].offsetLeft - el.children[0].offsetLeft);
  const start = x + width * 0.8;
  const center = y + height / 2;
  await mouse.move(start, center);
  await mouse.down();
  for (const stop of dragStops) {
    await mouse.move(start - stride * stop.distance, center, { steps: 6 });
    await assertDragPosition(row, stride, stop);
  }
  await mouse.up();
}

export async function checkMouseDrag(app) {
  const page = app.page();
  const row = app.locator(".experience-row").first();
  await dragAcrossLoop(row, page.mouse);
  await dragAcrossEdge(row, page.mouse);
  assert.match(await page.locator("#received").innerText(), /No message received/);
  await app.locator('[data-id="film"]').click();
  await page.locator("#received").filter({ hasText: "recoup-music-video" }).waitFor();
}
