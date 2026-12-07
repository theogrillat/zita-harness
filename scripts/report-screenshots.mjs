#!/usr/bin/env node
// Screenshots of every state of `zita report`'s page, at a laptop's size
// (1440 × 800) and a wide screen's (2560 × 1300), for a pull request. Run it
// by hand after `npm run build`; it is not part of the tests.
//
//   node scripts/report-screenshots.mjs --repo <git repo> --out <folder> [--log <findings.jsonl>]
//
// --repo: a repo with zita set up, whose real statuses and baseline history
//         the pages show (its own findings log is not read). With no
//         baseline in its history, a made-up one.
// --log:  a real findings log, shown in the "log, no baseline" state.
// The log of the team is always made up (scripts/report-synthetic.mjs), and
// the page says nothing of it: the pull request does.
//
// It prints the page's size and how fast it draws and redraws.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openChrome, openReport, redrawTime } from "./report-browser.mjs";
import { syntheticReport } from "./report-synthetic.mjs";

const dist = new URL("../dist/", import.meta.url);
const zita = {
  ...(await import(new URL("findings-log.js", dist).href)),
  ...(await import(new URL("findings-counts.js", dist).href)),
  ...(await import(new URL("report/data.js", dist).href)),
};
const { renderReport } = await import(new URL("report/page.js", dist).href);

const { values } = parseArgs({ options: { out: { type: "string" }, repo: { type: "string" }, log: { type: "string" } } });
if (values.out === undefined || values.repo === undefined) {
  console.error("Usage: node scripts/report-screenshots.mjs --repo <git repo> --out <folder> [--log <findings.jsonl>]");
  process.exit(2);
}
const out = resolve(values.out);
mkdirSync(out, { recursive: true });

// The real repo's baseline and statuses, read with an empty zita folder so no log of this machine comes in.
const empty = await mkdtemp(join(tmpdir(), "zita-shots-"));
const real = await zita.buildReport(resolve(values.repo), null, { ...process.env, ZITA_HOME: empty });
if (real.setup.state !== "read") {
  console.error(`The repo's .zita/ was not read: ${real.setup.reason}`);
  process.exit(2);
}
const name = basename(resolve(values.repo));
const base = syntheticReport(zita, { name, checks: real.checks, zones: real.zones, setup: real.setup, baseline: real.baseline.state === "history" ? real.baseline : null });
const clone = () => structuredClone(base);
const realLog = values.log === undefined ? null : zita.parseLog(readFileSync(values.log, "utf8"));

/** Each state: a change to the data, and the address to open. */
const STATES = [
  ["overview", (data) => data, ""],
  ["checks", (data) => data, "view=checks"],
  ["check-detail", (data) => data, "view=checks&check=DAT-6"],
  ["branches", (data) => data, "view=branches"],
  ["branch-timeline", (data) => data, "view=branches"],
  ["repos", (data) => data, "view=repos"],
  ["full-chart", (data) => data, "full=calibration"],
  ["full-table", (data) => data, "view=checks&full=checks"],
  ["zone", (data) => data, "zone=TST"],
  ["debt-folder", (data) => data, ""],
  ["no-log", (data) => ({ ...data, repos: data.repos.map((repo) => ({ ...repo, runs: [], findings: [], decisions: [], settlements: [] })) }), ""],
  ["no-baseline", (data) => ({ ...data, baseline: { state: "none", reason: `${name} has no .zita/baseline.json.` } }), ""],
  ["nothing", (data) => ({ ...data, here: null, repos: [], baseline: { state: "none", reason: "this repo has no .zita/baseline.json." }, setup: { state: "unread", reason: "no .zita/ folder." } }), ""],
  ["outside", (data) => ({ ...data, here: null, baseline: { state: "none", reason: "the report was made outside a git repo." }, setup: { state: "unread", reason: "not inside a git repo." } }), ""],
  ["one-commit", (data) => ({ ...data, baseline: { ...data.baseline, points: data.baseline.points.slice(0, 1) } }), ""],
  ["one-run", (data) => ({ ...data, repos: data.repos.map((repo) => ({ ...repo, runs: repo.runs.slice(0, 1), findings: repo.findings.filter((line) => line.time === repo.runs[0].time), decisions: [], settlements: [] })) }), ""],
  ["no-match", (data) => data, "zone=CTX&stage=push"],
  ["invalid-commit", (data) => {
    const points = [...data.baseline.points];
    points.splice(Math.min(3, points.length - 1), 0, { commit: "0badc0ffee0badc0ffee0badc0ffee0badc0ffee", date: points[Math.min(2, points.length - 1)].date.replace(/T.*/, "T23:00:00.000Z"), message: "merge main", state: "invalid", problem: "merge conflict markers" });
    return { ...data, baseline: { ...data.baseline, points } };
  }, ""],
  ["no-branch", (data) => (realLog === null ? data : { ...data, here: "folder:trial", repos: [{ key: "folder:trial", name: "a trial repo", url: null, folders: ["trial"], unreadable: realLog.unreadable, ...zita.reportRecords(realLog.records) }], baseline: { state: "none", reason: "the trial repo has no .zita/baseline.json." } }), "view=branches"],
  ["version", (data) => ({ ...data, version: 99 }), ""],
];

const browser = await openChrome();
const sizes = [["laptop", 1440, 800], ["wide", 2560, 1300]];
const numbers = [];
try {
  for (const [state, change, hash] of STATES) {
    const file = join(out, `${state}.html`);
    writeFileSync(file, renderReport(change(clone())));
    for (const [size, width, height] of sizes) {
      const { page, firstDraw, outside, errors } = await openReport(browser, file, { hash, width, height, scale: 2 });
      if (state === "branch-timeline") {
        const key = await page.evaluate(() => document.querySelector('[data-key^="branch:"]')?.getAttribute("data-key")?.slice("branch:".length) ?? "");
        await page.evaluate((pick) => { location.hash = `view=branches&branchpick=${encodeURIComponent(pick)}`; }, key);
        await page.waitForSelector('[data-key="panel:timeline"]');
        await page.evaluate(() => { document.querySelector('[data-key="panel:timeline"]').scrollIntoView({ block: "start" }); window.scrollBy(0, -100); });
      }
      if (state === "check-detail") await page.evaluate(() => { document.querySelector('[data-key="panel:detail"]')?.scrollIntoView({ block: "start" }); window.scrollBy(0, -100); });
      if (state === "debt-folder") {
        const path = await page.evaluate(() => document.querySelector('[data-key^="tm:"]')?.getAttribute("data-key")?.slice(3) ?? "");
        await page.evaluate((pick) => { location.hash = `path=${encodeURIComponent(pick)}`; }, path);
        await page.evaluate(() => { document.querySelector('[data-key="panel:debt"]')?.scrollIntoView({ block: "start" }); window.scrollBy(0, -100); });
      }
      if (state === "overview" && size === "laptop") {
        numbers.push(["first draw", firstDraw]);
        for (const [label, next] of [["zone filter", "zone=TST"], ["checks view", "view=checks"], ["check detail", "view=checks&check=DAT-6"], ["branches view", "view=branches"], ["back to overview", ""], ["full screen", "full=distance"], ["back to the grid", ""]]) numbers.push([label, Math.round(await redrawTime(page, next))]);
      }
      if (outside.length > 0 || errors.length > 0) throw new Error(`${state}: ${[...outside, ...errors].join(" | ")}`);
      await page.waitForTimeout(150);
      await page.screenshot({ path: join(out, `${state}-${size}.png`) });
      await page.close();
    }
    console.log(`${state}: done`);
  }
} finally {
  await browser.close();
}
const bytes = readFileSync(join(out, "overview.html")).length;
console.log(`page: ${(bytes / 1e6).toFixed(1)} MB`);
for (const [label, ms] of numbers) console.log(`${label}: ${String(ms)} ms`);
