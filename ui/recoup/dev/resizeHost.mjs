/** Wait for the new viewport to reach the embedded app. */
export async function resizeHost(app, viewport) {
  await app.page().setViewportSize(viewport);
  await app.waitForFunction(width => innerWidth === width, viewport.width);
  await app.evaluate(
    () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}
