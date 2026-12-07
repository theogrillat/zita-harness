/**
 * The report's page in a real browser: the Chrome installed on this machine,
 * driven by playwright-core. With no Chrome, these tests fail and say what to
 * install; they never skip.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CHECKS } from "../src/checks.ts";
import { calibrationOf, checkRows, distanceOf, driftOf, ENOUGH_DECISIONS, noFilter, OVERRULED_ENOUGH, silentChecks } from "../src/findings-counts.ts";
import { parseLog } from "../src/findings-log.ts";
import { REPORT_VERSION, reportRecords, type ReportCheck, type ReportData } from "../src/report/data.ts";
import { BORDERS } from "../src/report/design.ts";
import { renderReport } from "../src/report/page.ts";
import { ZONES, zoneOf } from "../src/zones.ts";
// @ts-expect-error: a plain script, shared with scripts/report-screenshots.mjs, with no types.
import { openChrome, openReport, redrawTime } from "../scripts/report-browser.mjs";
// @ts-expect-error: as above.
import { syntheticReport } from "../scripts/report-synthetic.mjs";
import { makeDir } from "./helpers.ts";

type Opened = { page: Page; firstDraw: number; outside: string[]; errors: string[] };
const open = openReport as (browser: Browser, file: string, options?: { hash?: string; width?: number; height?: number }) => Promise<Opened>;
const redraw = redrawTime as (page: Page, hash: string) => Promise<number>;

/** zita's checks with made-up statuses: most applied and measurable, some judged on each change only, some pending. */
const CHECKS_HERE: ReportCheck[] = CHECKS.map((check, index) => ({
  id: check.id,
  name: check.name,
  protects: check.protects,
  zone: zoneOf(check.id) ?? "",
  skill: check.skill,
  reviewed: false,
  status: index % 13 === 0 ? "pending" : "applied",
  measure: index % 13 === 0 ? null : index % 3 === 0 ? "judged-only" : "measurable",
}));
const ZONES_HERE = ZONES.map((zone) => ({ id: zone.id, name: zone.name }));
const zita = { parseLog, reportRecords, checkRows, silentChecks, noFilter, REPORT_VERSION };
/** A made-up repo's report: 3 months of a team of 6, or less with `log`. */
const made = (log: object = {}): ReportData => (syntheticReport as (z: object, options: object) => ReportData)(zita, { name: "acme", checks: CHECKS_HERE, zones: ZONES_HERE, log });

let browser: Browser;
const dir = makeDir("zita-page-");
/** Writes a page for `data` and opens it at `hash`, at a laptop's size unless `size` says otherwise. */
async function page(data: ReportData, hash = "", name = "page", size: { width: number; height: number } = { width: 1440, height: 800 }): Promise<Opened> {
  const file = join(dir, `${name}.html`);
  writeFileSync(file, renderReport(data));
  return open(browser, file, { hash, ...size });
}
/** The address key of `data`'s branch with the latest run, as the branches list names it. */
const latestBranch = (data: ReportData) => `${data.here!} ${data.repos[0]!.runs.at(-1)!.branch ?? ""}`;

beforeAll(async () => {
  browser = (await openChrome()) as Browser;
});
afterAll(async () => {
  await browser?.close();
});

describe("the report's page in a browser", () => {
  const small = made({ days: 10, runsPerDay: 6 });

  test("loads nothing from outside and throws nothing, in every view", async () => {
    for (const hash of ["", "view=checks&check=DAT-6", "view=branches", "view=repos", "zone=TST", "zone=CTX&stage=push"]) {
      const { page: opened, outside, errors } = await page(small, hash, "views");
      expect([hash, outside, errors]).toEqual([hash, [], []]);
      await opened.close();
    }
  });

  test("every chart has a text alternative, and the alternatives give the data's numbers", async () => {
    const { page: opened } = await page(small);
    const charts = await opened.$$eval("svg.chart", (all) => all.filter((svg) => svg.closest("[aria-hidden=true]") === null).map((svg) => [svg.getAttribute("role"), svg.getAttribute("aria-label") ?? ""]));
    expect(charts.length).toBeGreaterThanOrEqual(4);
    for (const [role, label] of charts) {
      expect(role).toBe("img");
      expect(label?.length ?? 0).toBeGreaterThan(20);
    }
    const alt = (caption: string) => opened.$$eval(`table[data-alt^="${caption}"] tbody tr`, (rows) => rows.map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent ?? "")));
    // The line's alternative ends on the entries left, which the headline gives too.
    const distance = distanceOf(small.baseline, { zone: null, from: null, to: null }, null)!;
    const commits = await alt("Baseline entries per commit");
    expect(Number(commits.at(-1)![2])).toBe(distance.left);
    expect(await opened.textContent(".headline .num")).toBe(distance.left!.toLocaleString("en-US"));
    // The drift chart's alternative sums to what the data holds.
    const drift = driftOf(small, { ...noFilter(), repo: small.here });
    const bins = await alt("New and drift per");
    expect(bins.reduce((sum, row) => sum + Number(row[2]), 0)).toBe(drift.bins.reduce((sum, bin) => sum + bin.new, 0));
    expect(bins.reduce((sum, row) => sum + Number(row[3]), 0)).toBe(drift.bins.reduce((sum, bin) => sum + bin.drift, 0));
    // The calibration chart's alternative lists every check placed on it.
    const calibration = calibrationOf(checkRows(small, { ...noFilter(), repo: small.here }), ENOUGH_DECISIONS, OVERRULED_ENOUGH);
    expect((await alt("Checks by times shown")).map((row) => row[0])).toEqual(calibration.dots.map((dot) => dot.check));
    // The treemap names its biggest folders.
    expect(await opened.getAttribute("svg.chart[aria-label^='Treemap']", "aria-label")).toMatch(/^Treemap of all files: \S+ [\d,]+/);
    await opened.close();
    // A check's story and a branch's runs each come with their numbers.
    const { page: detail } = await page(small, "view=checks&check=DAT-6", "detail");
    expect(await detail.$$eval("table[data-alt]", (all) => all.map((table) => table.getAttribute("data-alt")))).toEqual(["Entries in the baseline per commit", expect.stringMatching(/^Findings shown and decisions per (day|week)$/)]);
    await detail.close();
    const { page: timeline } = await page(small, `view=branches&branchpick=${encodeURIComponent(latestBranch(small))}`, "timeline");
    expect(await timeline.$$eval("table[data-alt='Runs on this branch'] tbody tr", (rows) => rows.length)).toBeGreaterThan(0);
    await timeline.close();
  });

  test("each frame is one of the eight line styles, by its job", async () => {
    const styles = new Set(BORDERS.map((border) => `${border.kind} ${border.level}`));
    for (const hash of ["", "zone=CTX&stage=push", "view=checks&check=DAT-6", "view=branches", "zone=TST&full=distance", "view=checks&check=DAT-6&full=detail"]) {
      const { page: opened } = await page(small, hash, "frames");
      const frames = await opened.$$eval("[data-frame]", (all) => all.map((node) => node.getAttribute("data-frame") ?? ""));
      expect(frames.length).toBeGreaterThan(0);
      expect(frames.filter((frame) => !styles.has(frame))).toEqual([]);
      await opened.close();
    }
  });

  test("prints the four views one after another", async () => {
    // Full screen is left out of print: every view is laid out whole.
    const { page: opened } = await page(small, "full=calibration", "print");
    await opened.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    expect(await opened.$$eval(".print-view .print-title", (all) => all.map((title) => title.textContent))).toEqual(["overview", "checks", "branches", "repos"]);
    expect(await opened.$$eval(".print-view:first-child .p", (all) => all.map((panel) => panel.getAttribute("data-key")))).toEqual(["panel:distance", "panel:calibration", "panel:debt", "panel:drift"]);
    // Its charts are drawn at the height they need, not at the screen's grid.
    expect(await opened.$$eval(".print-view:first-child svg.chart", (all) => all.map((svg) => svg.getAttribute("viewBox")?.split(" ")[3]))).toEqual(["200", "236", "320", "170"]);
    await opened.close();
  });

  test("works by keyboard: views, panels, rows, opening, the tooltip, going back, the filters and the words", async () => {
    const { page: opened } = await page(small);
    const hash = () => opened.evaluate(() => location.hash);
    const focused = () => opened.evaluate(() => document.activeElement?.getAttribute("data-key") ?? document.activeElement?.tagName ?? "");
    // Tab reaches the first panel; j moves to its first row and the tooltip shows its exact values; Enter opens it.
    await opened.keyboard.press("Tab");
    while (!(await focused()).startsWith("panel:")) await opened.keyboard.press("Tab");
    expect(await focused()).toBe("panel:distance");
    await opened.keyboard.press("j");
    expect(await focused()).toMatch(/^(dist|zone):/);
    expect(await opened.isVisible(".tip.on")).toBe(true);
    // The tooltip shows the mark's words as text, its first line in bold.
    const tip = await opened.textContent(".tip.on");
    expect(tip).not.toContain("[object");
    expect(tip).toBe(await opened.evaluate(() => `${document.activeElement?.getAttribute("data-tip") ?? ""}\n`));
    while (!(await focused()).startsWith("zone:")) await opened.keyboard.press("j");
    const zone = (await focused()).slice("zone:".length);
    await opened.keyboard.press("Enter");
    await expect.poll(hash).toBe(`#zone=${zone}`);
    // Esc clears the filters; a number key switches the view.
    await opened.keyboard.press("Escape");
    await expect.poll(hash).toBe("");
    // In the debt map, Enter opens a folder and Esc goes back up as the map shows it.
    await opened.focus('[data-key="panel:debt"]');
    await opened.keyboard.press("j");
    while (!(await focused()).startsWith("tm:")) await opened.keyboard.press("j");
    await opened.keyboard.press("Enter");
    await expect.poll(hash).toMatch(/^#path=/);
    await opened.keyboard.press("Escape");
    await expect.poll(hash).toBe("");
    await opened.keyboard.press("2");
    await opened.waitForSelector('[data-key="tab:checks"][aria-selected="true"]');
    await opened.focus('[data-key="panel:checks"]');
    await opened.keyboard.press("j");
    while (!(await focused()).startsWith("check:")) await opened.keyboard.press("j");
    const check = (await focused()).slice("check:".length);
    await opened.keyboard.press("Enter");
    await expect.poll(hash).toBe(`#view=checks&check=${encodeURIComponent(check)}`);
    await opened.waitForSelector('[data-key="panel:detail"]');
    await opened.keyboard.press("Escape");
    await expect.poll(hash).toBe("#view=checks");
    // Branches: pick one, read its runs.
    await opened.keyboard.press("3");
    await opened.waitForSelector('[data-key="panel:branches"]');
    await opened.focus('[data-key="panel:branches"]');
    await opened.keyboard.press("j");
    await opened.keyboard.press("Enter");
    await opened.waitForSelector('[data-key="panel:timeline"]');
    // The filters are one key away, and the words behind "?".
    await opened.keyboard.press("/");
    expect(await opened.evaluate(() => document.activeElement?.tagName)).toBe("SELECT");
    await opened.keyboard.press("Escape");
    await opened.keyboard.press("?");
    await opened.waitForSelector("dialog[open] dl.terms");
    await opened.close();
  });

  /** Each panel of the view showing, against the grid it sits in: the grid lines its edges meet, or what they miss. Reads the grid's tracks from the browser, not from the page's code. */
  const cells = (opened: Page) =>
    opened.evaluate(() => {
      const near = (value: number, lines: number[]) => lines.findIndex((line) => Math.abs(line - value) <= 1);
      return [...document.querySelectorAll<HTMLElement>("main .p")].map((panel) => {
        const grid = panel.parentElement!;
        const style = getComputedStyle(grid);
        const box = grid.getBoundingClientRect();
        const own = panel.getBoundingClientRect();
        const tracks = (sizes: string, start: number, gap: number) => {
          const starts: number[] = [], ends: number[] = [];
          let at = start;
          for (const size of sizes.split(" ").map(Number.parseFloat)) { starts.push(at); ends.push(at + size); at += size + gap; }
          return { starts, ends };
        };
        const cols = tracks(style.gridTemplateColumns, box.left, Number.parseFloat(style.columnGap));
        const rows = tracks(style.gridTemplateRows, box.top, Number.parseFloat(style.rowGap));
        return { key: panel.getAttribute("data-key") ?? "", grid: style.display, cols: cols.starts.length, area: [near(own.left, cols.starts), near(own.right, cols.ends), near(own.top, rows.starts), near(own.bottom, rows.ends)], height: own.height, bottom: own.bottom };
      });
    });
  /** The views and picks the grid is checked in. */
  const gridViews = ["", "zone=TST", "view=checks", "view=checks&check=DAT-6", "view=branches", `view=branches&branchpick=${encodeURIComponent(latestBranch(small))}`, "view=repos"];

  test("in every view, at the laptop, the wide and the one-column size, each panel fills its grid cell and leaves no cell empty", async () => {
    for (const [width, height] of [[1440, 800], [2560, 1300], [1000, 800]] as const) {
      for (const hash of gridViews) {
        const { page: opened } = await page(small, hash, "grid", { width, height });
        const panels = await cells(opened);
        expect(panels.length).toBeGreaterThan(0);
        for (const panel of panels) {
          // Its four edges each meet a grid line: it fills its cell, and the panels of a row share its top and bottom.
          expect([width, hash, panel.key, panel.grid, panel.area.some((line) => line < 0)]).toEqual([width, hash, panel.key, "grid", false]);
        }
        // Every column of every row holds a panel: no hole beside one.
        const covered = new Set(panels.flatMap((panel) => Array.from({ length: panel.area[3]! - panel.area[2]! + 1 }, (_, r) => Array.from({ length: panel.area[1]! - panel.area[0]! + 1 }, (_, c) => `${String(panel.area[2]! + r)}:${String(panel.area[0]! + c)}`)).flat()));
        const rows = Math.max(...panels.map((panel) => panel.area[3]!)) + 1;
        expect([width, hash, covered.size]).toEqual([width, hash, rows * panels[0]!.cols]);
        await opened.close();
      }
    }
  });

  test("Overview's top row fits a laptop's screen whole, and a long list scrolls inside its panel with its header row in view", async () => {
    const { page: opened } = await page(small, "", "fold");
    const keys = await opened.evaluate(() => document.querySelector("footer.keys")!.getBoundingClientRect().top);
    for (const key of ["distance", "calibration"]) expect(await opened.evaluate((k) => document.querySelector(`[data-key="panel:${k}"]`)!.getBoundingClientRect().bottom, key)).toBeLessThanOrEqual(keys);
    await opened.evaluate(() => { location.hash = "view=checks"; });
    await opened.waitForSelector('[data-key="panel:checks"]');
    const list = await opened.evaluate(() => {
      const panel = document.querySelector('[data-key="panel:checks"]')!;
      const head = panel.querySelector("thead th")!;
      const scroller = head.closest(".list")!;
      const before = scroller.scrollHeight > scroller.clientHeight;
      scroller.scrollTop = 400;
      const top = scroller.getBoundingClientRect().top;
      return { scrolls: before, scrolled: scroller.scrollTop, headAt: Math.round(head.getBoundingClientRect().top - top), panelBottom: panel.getBoundingClientRect().bottom, keys: document.querySelector("footer.keys")!.getBoundingClientRect().top };
    });
    expect(list).toEqual({ scrolls: true, scrolled: 400, headAt: 0, panelBottom: expect.any(Number), keys: expect.any(Number) });
    expect(list.panelBottom).toBeLessThanOrEqual(list.keys);
    await opened.close();
  });

  test("a panel goes full screen and back by its control and by f, Esc leaves it first, and the address keeps it", async () => {
    for (const [width, height] of [[1440, 800], [2560, 1300]] as const) {
      const { page: opened } = await page(small, "zone=TST", "full", { width, height });
      const hash = () => opened.evaluate(() => location.hash);
      const shown = () => opened.$$eval("main .p", (all) => all.map((panel) => panel.getAttribute("data-key")));
      const plot = (key: string) => opened.evaluate((k) => { const box = document.querySelector(`[data-key="panel:${k}"] svg.chart`)!.getBoundingClientRect(); return box.width * box.height; }, key);
      const inCell = await plot("calibration");
      // The control in the frame's top edge.
      const control = '[data-key="full:calibration"]';
      expect(await opened.getAttribute(control, "aria-pressed")).toBe("false");
      expect(await opened.textContent(control)).toBe(" f full ");
      await opened.click(control);
      await expect.poll(hash).toBe("#zone=TST&full=calibration");
      await expect.poll(shown).toEqual(["panel:calibration"]);
      expect(await opened.getAttribute(control, "aria-pressed")).toBe("true");
      expect(await opened.textContent(control)).toBe(" f grid ");
      // It fills the page under the header, above the key line; the views, the filters and the key line stay.
      const room = await opened.evaluate(() => ({ panel: document.querySelector('[data-key="panel:calibration"]')!.getBoundingClientRect(), header: document.querySelector("header.top")!.getBoundingClientRect(), keys: document.querySelector("footer.keys")!.getBoundingClientRect() }));
      expect(room.panel.top).toBeGreaterThan(room.header.bottom);
      expect(room.keys.top - room.panel.bottom).toBeLessThan(40);
      expect(room.keys.top - room.panel.bottom).toBeGreaterThan(0);
      expect(await opened.textContent("footer.keys")).toContain("f full screen");
      // Its chart lays itself out again for the room: a larger plot area.
      expect(await plot("calibration")).toBeGreaterThan(inCell * 1.5);
      // A refresh keeps it; a filter keeps working in it.
      await opened.reload();
      await opened.waitForSelector('[data-key="panel:calibration"]');
      await expect.poll(shown).toEqual(["panel:calibration"]);
      await opened.selectOption('select[name="stage"]', "turn-end");
      await expect.poll(hash).toBe("#zone=TST&stage=turn-end&full=calibration");
      await expect.poll(shown).toEqual(["panel:calibration"]);
      // Back undoes the filter, then full screen.
      await opened.goBack();
      await expect.poll(hash).toBe("#zone=TST&full=calibration");
      await opened.goBack();
      await expect.poll(hash).toBe("#zone=TST");
      await expect.poll(shown).toEqual(["panel:distance", "panel:calibration", "panel:debt", "panel:drift"]);
      // By the key: f shows the focused panel full screen, and puts it back.
      await opened.focus('[data-key="panel:distance"]');
      await opened.keyboard.press("f");
      await expect.poll(hash).toBe("#zone=TST&full=distance");
      await opened.waitForSelector('[data-key="full:distance"][aria-pressed="true"]');
      await opened.keyboard.press("f");
      await expect.poll(hash).toBe("#zone=TST");
      await expect.poll(shown).toEqual(["panel:distance", "panel:calibration", "panel:debt", "panel:drift"]);
      // Esc leaves full screen first, then clears the filters as before.
      await opened.focus('[data-key="panel:debt"]');
      await opened.keyboard.press("f");
      await expect.poll(hash).toBe("#zone=TST&full=debt");
      await opened.waitForSelector('[data-key="full:debt"][aria-pressed="true"]');
      await opened.keyboard.press("Escape");
      await expect.poll(hash).toBe("#zone=TST");
      await expect.poll(shown).toEqual(["panel:distance", "panel:calibration", "panel:debt", "panel:drift"]);
      await opened.keyboard.press("Escape");
      await expect.poll(hash).toBe("");
      // A click that moves to another view does so, and leaves full screen.
      await opened.evaluate(() => { location.hash = "full=calibration"; });
      await opened.waitForSelector('[data-key="full:calibration"][aria-pressed="true"]');
      await opened.click('[data-key^="cal:"]');
      await expect.poll(hash).toMatch(/^#view=checks&check=[^&]+$/);
      // A link opens a detail panel full screen; changing view leaves it.
      await opened.evaluate(() => { location.hash = "view=checks&check=DAT-6&full=detail"; });
      await opened.waitForSelector('[data-key="full:detail"][aria-pressed="true"]');
      await expect.poll(shown).toEqual(["panel:detail"]);
      await opened.keyboard.press("3");
      await expect.poll(hash).toBe("#view=branches&check=DAT-6");
      // A table panel full screen: its list takes the room.
      await opened.evaluate(() => { location.hash = "view=checks&full=checks"; });
      await opened.waitForSelector('[data-key="full:checks"][aria-pressed="true"]');
      const list = await opened.evaluate(() => { const scroller = document.querySelector('[data-key="panel:checks"] .list')!; return scroller.clientHeight; });
      expect(list).toBeGreaterThan(height * 0.6);
      // A pick in it that opens a detail leaves full screen, so the detail shows beside its list.
      await opened.click('[data-key="panel:checks"] [data-key^="check:"]');
      await expect.poll(hash).toMatch(/^#view=checks&check=[^&]+$/);
      await expect.poll(shown).toEqual(["panel:checks", "panel:detail"]);
      // A link to a panel the view does not hold opens the grid, and the address drops it.
      await opened.evaluate(() => { location.hash = "view=branches&full=detail"; });
      await expect.poll(hash).toBe("#view=branches");
      await expect.poll(shown).toEqual(["panel:branches"]);
      await opened.close();
    }
  });

  test("text from the data is shown as text, never as markup", async () => {
    const data = made({ days: 2, runsPerDay: 3 });
    const repo = data.repos[0]!;
    repo.findings[0] = { ...repo.findings[0]!, check: "DAT-6", message: '<img src="https://evil.example/x.png" onerror="window.pwned=1">', code: "</script><b>bold</b>" };
    const { page: opened, outside } = await page(data, "view=checks&check=DAT-6", "markup");
    expect(await opened.$$eval("img, main b", (all) => all.filter((node) => node.textContent === "bold" || node.tagName === "IMG").length)).toBe(0);
    expect(await opened.textContent("[data-key='panel:detail']")).toContain('<img src="https://evil.example/x.png"');
    expect(outside).toEqual([]);
    expect(await opened.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
    await opened.close();
  });

  test("3 months of a team of 6 draws within 1.5 s, and redraws within 100 ms", async () => {
    const data = made();
    const repo = data.repos[0]!;
    expect(repo.runs.length).toBeGreaterThan(6000);
    expect(repo.findings.length).toBeGreaterThan(18000);
    expect(repo.decisions.length).toBeGreaterThan(6000);
    const { page: opened, firstDraw } = await page(data, "", "three-months");
    expect(firstDraw).toBeLessThan(1500);
    // Each change of the address, the first time: no warm-up.
    const times: [string, number][] = [];
    for (const hash of ["zone=TST", "view=checks", "view=checks&check=DAT-6", "view=checks&check=DAT-6&full=detail", "view=branches", "", "full=distance", "full=calibration", ""]) times.push([hash, await redraw(opened, hash)]);
    expect(times.filter(([, ms]) => ms >= 100)).toEqual([]);
    await opened.close();
  });
});
