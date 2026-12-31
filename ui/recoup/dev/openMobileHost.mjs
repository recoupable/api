import { portrait } from "./mobileLayout.mjs";

// A laptop with a fine primary pointer can still receive touch gestures.
function emulateHybridPointer() {
  // Keep the browser's native touch count so the fine-pointer case exercises any-pointer.
  const media = window.matchMedia.bind(window);
  window.matchMedia = query => {
    if (query.includes("any-pointer")) return media("all");
    if (query.includes("hover: none") || query.includes("pointer: coarse")) return media("not all");
    return media(query);
  };
}

function serveLocalFiles(route) {
  const file = new URL(route.request().url()).pathname;
  return ["/host.html", "/host.js", "/preview.html"].includes(file)
    ? route.fulfill({ path: `ui/recoup${file}` })
    : route.abort();
}

// Exercise the built app and real host handshake without making external requests.
export async function openMobileHost(browser, options = {}) {
  const { viewport = portrait, query = "?mobile", hybrid = false, hasTouch = true } = options;
  const page = await browser.newPage({ viewport, isMobile: hasTouch && !hybrid, hasTouch });
  page.setDefaultTimeout(6000);
  if (hybrid) await page.addInitScript(emulateHybridPointer);
  if (options.legacyScroll)
    await page.addInitScript(() => {
      delete window.onscrollend;
    });
  await page.route("**/*", serveLocalFiles);
  await page.goto(`https://recoup.test/host.html${query}`);
  const app = await (await page.waitForSelector("iframe")).contentFrame();
  await app.getByText("Choose an experience to start with your music.").waitFor();
  await app.evaluate(async () => {
    await document.fonts.ready;
  });
  return app;
}
