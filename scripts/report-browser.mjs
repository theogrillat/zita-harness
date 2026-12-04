// Opens report pages in the Chrome installed on this machine, through
// playwright-core (a dev dependency: it downloads no browser), and measures
// them. The report's browser test and its screenshot script share it.
import { chromium } from "playwright-core";

/** What to install, said once, when no Chrome can be started. */
export const NO_CHROME = "The report's browser checks drive the Google Chrome installed on this machine, and none could be started. Install Google Chrome (https://www.google.com/chrome/), or set ZITA_CHROME to a Chrome or Chromium executable.";

/** Starts Chrome: ZITA_CHROME when set, else the installed Google Chrome. Throws with what to install when there is none. */
export async function openChrome(env = process.env) {
  try {
    return env.ZITA_CHROME ? await chromium.launch({ executablePath: env.ZITA_CHROME }) : await chromium.launch({ channel: "chrome" });
  } catch (error) {
    throw new Error(`${NO_CHROME}\n(${error instanceof Error ? error.message.split("\n")[0] : String(error)})`);
  }
}

/**
 * Opens a report page at `hash` in a new page of `browser`, at `width` by
 * `height`, and waits for its first draw. Records every request other than
 * the page's own file and the `data:` URLs it carries, and every error the
 * page throws. Returns the page, how long the first draw took from the start
 * of loading (ms), those requests (`outside`) and those errors.
 */
export async function openReport(browser, file, { hash = "", width = 1440, height = 800, scale = 1 } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  const outside = [];
  const errors = [];
  const own = `file://${file}`;
  page.on("request", (request) => {
    const url = request.url();
    if (url.split("#")[0] !== own && !url.startsWith("data:")) outside.push(url);
  });
  page.on("pageerror", (error) => errors.push(error.message));
  const start = Date.now();
  await page.goto(`file://${file}${hash === "" ? "" : `#${hash}`}`);
  await page.waitForSelector("#app > .page, #app > main");
  const firstDraw = Date.now() - start;
  return { page, firstDraw, outside, errors };
}

/** How long the page takes to redraw after its address changes to `hash`, until the next frame (ms). */
export function redrawTime(page, hash) {
  return page.evaluate(
    (next) =>
      new Promise((done) => {
        const start = performance.now();
        window.addEventListener("hashchange", () => requestAnimationFrame(() => done(performance.now() - start)), { once: true });
        location.hash = next;
      }),
    hash,
  );
}
