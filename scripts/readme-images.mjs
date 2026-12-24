#!/usr/bin/env node
// Draws the README's images into docs/images/. Run it by hand after a check
// is added or the report's page changes:
//
//   npm run build && node scripts/readme-images.mjs
//
// The hero reads the checks from zita itself, so its map is never out of
// date. The report's data is made up (scripts/report-synthetic.mjs).
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openChrome, openReport } from "./report-browser.mjs";
import { syntheticReport } from "./report-synthetic.mjs";

const dist = (file) => import(new URL(`../dist/${file}`, import.meta.url).href);
const { CHECKS } = await dist("checks.js");
const { ZONES, zoneOf } = await dist("zones.js");
const { baseStyle } = await dist("report/design.js");
const { renderReport } = await dist("report/page.js");
const zita = { ...(await dist("findings-log.js")), ...(await dist("findings-counts.js")), ...(await dist("report/data.js")) };

const out = fileURLToPath(new URL("../docs/images/", import.meta.url));
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "zita-readme-"));
const SKILLS = readdirSync(new URL("../paradigms/", import.meta.url)).filter((file) => file.endsWith(".md")).length;

/** The order the README presents the zones in. */
const ORDER = ["DAT", "DES", "ARC", "FEA", "SIM", "TST", "PRD", "BLD", "CTX"];
/** The check the hero's finding is about. */
const PICKED = "DAT-1";

const rows = ORDER.map((id) => {
  const zone = ZONES.find((one) => one.id === id);
  const cells = CHECKS.filter((check) => zoneOf(check.id) === id)
    .map((check) => `<i class="${check.id === PICKED ? "on" : ""}">${check.id.split("-")[1]}</i>`)
    .join("");
  return `<div class="zone"><span>${zone.name}</span><div>${cells}</div></div>`;
}).join("");

const hero = `<!doctype html><meta charset="utf-8"><style>${baseStyle()}
body { width: 1280px; height: 560px; padding: 52px 56px; display: grid; grid-template-columns: 400px 1fr; gap: 56px; overflow: hidden; }
h1 { font-size: 104px; line-height: 92px; margin: 0 0 34px -6px; letter-spacing: -5px; }
.say { font-size: 21px; line-height: 32px; }
.count { margin-top: 40px; display: flex; gap: 40px; }
.count b { display: block; font-size: 36px; line-height: 44px; }
.count span { color: var(--muted); font-size: 15px; }
.left { display: flex; flex-direction: column; justify-content: center; }
.right { display: flex; flex-direction: column; justify-content: center; gap: 28px; }
.zone { display: flex; align-items: center; height: 31px; }
.zone > span { width: 142px; color: var(--muted); font-size: 14px; }
.zone > div { display: flex; gap: 4px; }
i { font-style: normal; width: 22px; height: 23px; border-radius: 4px; font-size: 11px; line-height: 23px; text-align: center; color: var(--muted); background: var(--tint-on); }
i.on { background: var(--worse); color: #000; font-weight: 700; }
.card { border: 1px solid var(--edge-lo); border-radius: var(--r-panel); padding: 15px 18px; font-size: 14px; line-height: 23px; }
</style>
<div class="left"><h1>zita</h1>
<div class="say">Teach your coding agent<br>how to design software.<br><span class="mu">Then check that it did.</span></div>
<div class="count"><div><b>${String(SKILLS)}</b><span>paradigms</span></div><div><b>${String(CHECKS.length)}</b><span>checks</span></div></div></div>
<div class="right"><div>${rows}</div>
<div class="card"><span class="worse">○</span> <b>${PICKED} · ${CHECKS.find((check) => check.id === PICKED).name}</b> <span class="fa">src/upload.ts:1</span><br>
<span class="mu">This type allows 32 combinations of its flags, options and modes.</span><br>
<span class="ac">→ choose-the-right-state › Only legal states</span></div></div>`;

/** zita's checks with made-up statuses, as in the report's own test. */
const checks = CHECKS.map((check, index) => ({
  id: check.id,
  name: check.name,
  protects: check.protects,
  zone: zoneOf(check.id) ?? "",
  skill: check.skill,
  reviewed: false,
  status: index % 13 === 0 ? "pending" : "applied",
  measure: index % 13 === 0 ? null : index % 3 === 0 ? "judged-only" : "measurable",
}));
const data = syntheticReport(zita, { name: "example-app", checks, zones: ZONES.map(({ id, name }) => ({ id, name })) });

const browser = await openChrome();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 560 }, deviceScaleFactor: 2 });
  await page.setContent(hero);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(out, "hero.png") });

  const file = join(tmp, "report.html");
  writeFileSync(file, renderReport(data));
  const { page: report, errors } = await openReport(browser, file, { width: 1440, height: 1000, scale: 2 });
  if (errors.length > 0) throw new Error(errors.join(" | "));
  await report.addStyleTag({ content: ".keys { display: none !important; }" });
  await report.waitForTimeout(200);
  // Cut under the first row of panels.
  const box = await report.locator('[data-key="panel:distance"]').boundingBox();
  await report.screenshot({ path: join(out, "report-overview.png"), clip: { x: 0, y: 0, width: 1440, height: box.y + box.height + 16 } });
  // The debt panel alone, with room for the title set into its top edge.
  const debt = report.locator('[data-key="panel:debt"]');
  await debt.evaluate((element) => { element.scrollIntoView({ block: "start" }); window.scrollBy(0, -160); });
  await report.waitForTimeout(200);
  const at = await debt.boundingBox();
  await report.screenshot({ path: join(out, "report-debt.png"), clip: { x: 0, y: at.y - 14, width: 1440, height: at.height + 28 } });
} finally {
  await browser.close();
}
