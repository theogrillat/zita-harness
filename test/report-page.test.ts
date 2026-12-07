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
/** Writes a page for `data` and opens it at `hash`. */
async function page(data: ReportData, hash = "", name = "page"): Promise<Opened> {
  const file = join(dir, `${name}.html`);
  writeFileSync(file, renderReport(data));
  return open(browser, file, { hash });
}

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
    const branch = small.repos[0]!.runs.at(-1)!.branch;
    const { page: timeline } = await page(small, `view=branches&branchpick=${encodeURIComponent(`${small.here!} ${branch ?? ""}`)}`, "timeline");
    expect(await timeline.$$eval("table[data-alt='Runs on this branch'] tbody tr", (rows) => rows.length)).toBeGreaterThan(0);
    await timeline.close();
  });

  test("each frame is one of the eight line styles, by its job", async () => {
    const styles = new Set(BORDERS.map((border) => `${border.kind} ${border.level}`));
    for (const hash of ["", "zone=CTX&stage=push", "view=checks&check=DAT-6", "view=branches"]) {
      const { page: opened } = await page(small, hash, "frames");
      const frames = await opened.$$eval("[data-frame]", (all) => all.map((node) => node.getAttribute("data-frame") ?? ""));
      expect(frames.length).toBeGreaterThan(0);
      expect(frames.filter((frame) => !styles.has(frame))).toEqual([]);
      await opened.close();
    }
  });

  test("prints the four views one after another", async () => {
    const { page: opened } = await page(small, "", "print");
    await opened.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    expect(await opened.$$eval(".print-view .print-title", (all) => all.map((title) => title.textContent))).toEqual(["overview", "checks", "branches", "repos"]);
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
    for (const hash of ["zone=TST", "view=checks", "view=checks&check=DAT-6", "view=branches", ""]) times.push([hash, await redraw(opened, hash)]);
    expect(times.filter(([, ms]) => ms >= 100)).toEqual([]);
    await opened.close();
  });
});
