/** Confirm the chosen input method delivers the film workflow to the host. */
export async function checkFilmLaunch(app, activate) {
  await activate(app.locator('[data-id="film"]'));
  await app.page().locator("#received").filter({ hasText: "recoup-music-video" }).waitFor();
}
