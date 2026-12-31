// Exercise the built app and real host handshake without making external requests.
export async function openMobileHost(
  browser,
  { width = 393, height = 852, query = "?mobile", hybrid = false } = {},
) {
  const page = await browser.newPage({
    viewport: { width, height },
    isMobile: !hybrid,
    hasTouch: true,
  });
  page.setDefaultTimeout(6000);
  if (hybrid) {
    // A laptop with a fine primary pointer can still receive touch gestures.
    await page.addInitScript(() => {
      const media = window.matchMedia.bind(window);
      window.matchMedia = query =>
        media(
          query.includes("any-pointer")
            ? "all"
            : query.includes("hover: none") || query.includes("pointer: coarse")
              ? "not all"
              : query,
        );
    });
  }
  await page.route("**/*", route => {
    const file = new URL(route.request().url()).pathname;
    return ["/host.html", "/host.js", "/preview.html"].includes(file)
      ? route.fulfill({ path: `ui/recoup${file}` })
      : route.abort();
  });
  await page.goto(`https://recoup.test/host.html${query}`);
  const app = await (await page.waitForSelector("iframe")).contentFrame();
  await app.getByText("Choose an experience to start with your music.").waitFor();
  await app.evaluate(async () => {
    await document.fonts.ready;
  });
  return app;
}
