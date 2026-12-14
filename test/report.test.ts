import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { CHECKS } from "../src/checks.ts";
import { REVIEWER_CORES } from "../src/reviewer-cores.ts";
import { checkRows, keeps, noFilter, silentChecks, notKnown, overruledShare, type ReportFilter } from "../src/findings-counts.ts";
import { parseLog } from "../src/findings-log.ts";
import { repoHome } from "../src/home.ts";
import { readReportArgs, writeReport } from "../src/report/command.ts";
import { reportRecords, type ReportData, type ReportRepo } from "../src/report/data.ts";
import { DATA_BLOCK_ID, renderReport } from "../src/report/page.ts";
import type { CheckRun } from "../src/turn-end/run.ts";
import { FINDINGS_LOG, logDecision, logRun } from "../src/turn-end/log.ts";
import { logProvenance, nameRepo, type Provenance } from "../src/turn-end/provenance.ts";
import { loadExtension, makeContext, makeDir, makeRepo, PROVENANCE, write, writeRoles } from "./helpers.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");
const FIXTURE = join(import.meta.dirname, "fixtures", "findings.jsonl");
const DAY_1 = "2026-01-05T10:00:00.000Z";
const DAY_2 = "2026-01-06T09:00:00.000Z";

/** One repo's data, from log lines. */
function repoOf(key: string, lines: readonly object[]): ReportRepo {
  const { records } = parseLog(lines.map((line) => JSON.stringify(line)).join("\n"));
  return { key, name: key, url: null, folders: [key], unreadable: 0, ...reportRecords(records) };
}

const BELIDOR = { name: "belidor", url: "git@github.com:acme/belidor.git" };
/** Where a line comes from, in the shape zita logs it (`Provenance`): a branch, a developer and the repo; the rest as any test's. */
const where = (branch: string, developer: string, repo: Provenance["repo"] = BELIDOR): Provenance => ({
  ...PROVENANCE,
  branch,
  repo,
  developer: { name: developer, email: `${developer}@example.com` },
});
const cast = (text: string) => ({ kind: "code", text });

/** A small log: DAT-6 fired in two runs and was decided three ways, TST-8 once after an edit. */
const SMALL = [
  { type: "run", time: DAY_1, stage: "turn-end", ran: ["DAT-6", "DAT-1", "TST-8"], ...where("feat", "ann") },
  { type: "finding", time: DAY_1, stage: "turn-end", check: "DAT-6", file: "a.ts", line: 1, message: "a cast", subject: cast("x as A"), ...where("feat", "ann") },
  { type: "finding", time: DAY_1, stage: "turn-end", check: "DAT-6", file: "b.ts", line: 2, message: "a cast", subject: cast("y as B"), ...where("feat", "ann") },
  { type: "decision", time: DAY_1, stage: "turn-end", check: "DAT-6", decision: "reject", reason: "parsed upstream", ...where("feat", "ann") },
  { type: "decision", time: DAY_1, stage: "turn-end", check: "DAT-6", decision: "dispute", reason: "the library types it", ...where("feat", "ann") },
  { type: "run", time: DAY_2, stage: "push", ran: ["DAT-6", "DAT-1", "ARC-2"], ...where("main", "bob") },
  { type: "finding", time: DAY_2, stage: "push", check: "DAT-6", file: "a.ts", line: 3, message: "a cast", subject: cast("x  as A"), ...where("main", "bob") },
  { type: "decision", time: DAY_2, stage: "edit", check: "DAT-6", decision: "accept", reason: "fixing", ...where("main", "bob") },
  { type: "decision", time: DAY_2, stage: "edit", check: "TST-8", decision: "accept", reason: "fair", ...where("main", "bob") },
  { type: "settlement", time: DAY_2, check: "DAT-6", state: "waived", settledBy: "judge", reason: "fine here", ...where("main", "bob") },
];

describe("the report's counts", () => {
  test("per check: runs, times shown, distinct findings, each decision, settlements and the share overruled", () => {
    const rows = checkRows({ repos: [repoOf("r", SMALL)] }, noFilter());
    expect(rows.map((row) => row.check)).toEqual(["DAT-6", "TST-8"]);
    expect(rows[0]).toMatchObject({ runs: 2, findings: 4, distinct: 2, decided: 3, accepted: 1, rejected: 1, disputed: 1, waived: 1, upheld: 0 });
    // Rejected, plus disputed and then waived, of those decided.
    expect(rows[0]!.overruled).toBeCloseTo(2 / 3);
    expect(rows[1]).toMatchObject({ runs: 0, findings: 1, distinct: 0, decided: 1, overruled: 0 });
  });

  test("the share overruled is none when nothing was decided, and never more than all", () => {
    expect(overruledShare({ decided: 0, rejected: 0, waived: 0 })).toBeNull();
    expect(overruledShare({ decided: 1, rejected: 1, waived: 1 })).toBe(1);
  });

  test("a check no line names either ran and found nothing, with the runs it ran in, or never ran; one only a reviewer judges is told apart", () => {
    const reviewed = new Set(REVIEWER_CORES.flatMap((core) => core.checks.map((covered) => covered.id)));
    const checks = CHECKS.map((check) => ({ id: check.id, zone: check.id.split("-")[0]!, name: check.name, skill: check.skill, reviewed: reviewed.has(check.id) }));
    const data = { repos: [repoOf("r", SMALL)], checks };
    const silent = (filter: Partial<ReportFilter>) => silentChecks(data, checkRows(data, { ...noFilter(), ...filter }), { ...noFilter(), ...filter });
    const all = silent({});
    // DAT-6 fired and TST-8 was decided: neither is silent. DAT-1 ran in both runs, ARC-2 in one.
    expect(all.ranNeverFired).toEqual([{ check: "ARC-2", runs: 1 }, { check: "DAT-1", runs: 2 }]);
    expect(all.neverRan).not.toContain("DAT-6");
    expect(all.neverRan).not.toContain("DAT-1");
    // A reviewer judges DAT-1 too, but it ran at the gates: it is not left out as reviewed only.
    expect(reviewed.has("DAT-1")).toBe(true);
    expect(all.reviewedOnly).toEqual(checks.filter((check) => check.reviewed && check.id !== "DAT-1").map((check) => check.id));
    expect(all.neverRan).toHaveLength(CHECKS.length - 4 - all.reviewedOnly.length);
    // The filters narrow the runs counted, and the zone the checks listed.
    // At turn end only, TST-8's decision (after an edit) is left out: it ran there and found nothing.
    expect(silent({ stage: "turn-end" }).ranNeverFired).toEqual([{ check: "DAT-1", runs: 1 }, { check: "TST-8", runs: 1 }]);
    expect(silent({ stage: "turn-end" }).neverRan).toContain("ARC-2");
    expect(silent({ zone: "DAT" }).ranNeverFired).toEqual([{ check: "DAT-1", runs: 2 }]);
    expect(silent({ zone: "DAT" }).neverRan.every((id) => id.startsWith("DAT-"))).toBe(true);
  });

  test("a dispute settled again counts once, at its latest state", () => {
    const resettled = [
      ...SMALL,
      { type: "settlement", time: DAY_2, id: "d1", check: "DAT-5", state: "waived", settledBy: "judge" },
      { type: "settlement", time: "2026-01-07T09:00:00.000Z", id: "d1", check: "DAT-5", state: "upheld", settledBy: "person" },
    ];
    expect(checkRows({ repos: [repoOf("r", resettled)] }, noFilter()).find((row) => row.check === "DAT-5")).toMatchObject({ waived: 0, upheld: 1 });
  });

  test("filters keep lines by repo, period, zone, stage, branch and developer; a settlement only with all stages", () => {
    const data = { repos: [repoOf("r", SMALL), repoOf("s", SMALL.slice(0, 2))] };
    const only = (filter: Partial<ReportFilter>) => checkRows(data, { ...noFilter(), ...filter });
    expect(only({ repo: "s" })[0]).toMatchObject({ check: "DAT-6", findings: 1, decided: 0 });
    expect(only({ from: "2026-01-06" }).find((row) => row.check === "DAT-6")).toMatchObject({ runs: 1, findings: 2, waived: 1 });
    expect(only({ to: "2026-01-05" }).find((row) => row.check === "DAT-6")).toMatchObject({ runs: 2, findings: 3, waived: 0 });
    expect(only({ zone: "TST" }).map((row) => row.check)).toEqual(["TST-8"]);
    expect(only({ stage: "push" })[0]).toMatchObject({ check: "DAT-6", runs: 1, findings: 1, decided: 0, waived: 0 });
    expect(only({ branch: "feat" }).map((row) => row.check)).toEqual(["DAT-6"]);
    expect(only({ developer: "bob <bob@example.com>" }).find((row) => row.check === "DAT-6")).toMatchObject({ findings: 2, waived: 1 });
    // An old line names no branch: it is kept under "(none)".
    expect(keeps({ ...noFilter(), branch: notKnown() }, "r", { time: DAY_1, stage: "push", check: "DAT-6", branch: null, developer: null })).toBe(true);
  });

  test("an old line lacks the fields added since, and still counts with them unknown", () => {
    const { records, unreadable } = parseLog(readFileSync(FIXTURE, "utf8"));
    expect(unreadable).toBe(1);
    const repo = { key: "old", name: "old", url: null, folders: ["old"], unreadable, ...reportRecords(records) };
    expect(repo.findings[0]).toMatchObject({ check: "DAT-6", branch: null, developer: null, code: "input as User", id: null });
    expect(checkRows({ repos: [repo] }, noFilter()).find((row) => row.check === "DAT-6")).toMatchObject({ runs: 2, distinct: null });
    // A run line that does not say which checks ran reads as null.
    expect(reportRecords(parseLog('{"type":"run","time":"2026-01-05T10:00:00.000Z","stage":"commit"}').records).runs[0]).toMatchObject({ ran: null, commit: null, branch: null });
  });

});

describe("the report's arguments", () => {
  test("takes a start day, a file, --no-open and --json", () => {
    expect(readReportArgs([])).toEqual({ kind: "page", since: null, out: null, open: true });
    expect(readReportArgs(["--since=2026-01-05", "--out", "r.html", "--no-open"])).toEqual({ kind: "page", since: "2026-01-05", out: "r.html", open: false });
    expect(readReportArgs(["--json"])).toEqual({ kind: "json", since: null });
    // In pi the report is a page: --json is refused, and the usage is the slash command's.
    expect(readReportArgs(["--json"], "pi")).toMatchObject({ problem: expect.stringContaining("Usage: /zita report [--since=YYYY-MM-DD] [--out <file>] [--no-open]") });
    expect(readReportArgs(["--since=yesterday"])).toMatchObject({ problem: expect.stringContaining("must be a day") });
    expect(readReportArgs(["--out"])).toMatchObject({ problem: expect.stringContaining("--out needs a file") });
    expect(readReportArgs(["--json", "--out", "x"])).toMatchObject({ problem: expect.stringContaining("writes no page") });
    expect(readReportArgs(["extra"])).toMatchObject({ problem: expect.stringContaining("is not an argument") });
  });
});

const BASELINE = (entries: Record<string, number>) =>
  JSON.stringify({
    version: 1,
    checks: Object.fromEntries(
      Object.entries(entries).map(([check, count]) => [
        check,
        {
          commit: null,
          fingerprint: "0123456789abcdef",
          entries: Array.from({ length: count }, (_, index) => ({ file: `f${String(index)}.ts`, subjectHash: index.toString(16).padStart(16, "0"), count: 2, text: "x" })),
        },
      ]),
    ),
  });

const env = (home: string) => ({ ...process.env, ZITA_HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" });

/**
 * A repo with three commits of `.zita/baseline.json` (5, 3 then 2 entries), on branch `feat` by ann, and a zita home with
 * its log (old lines, then a run zita's own writer logs there), another repo read from two checkouts, a folder named by
 * its lines only, a folder of old lines only, and a folder with no log. New lines are written by zita's log writers.
 */
async function setup() {
  const home = makeDir("zita-home-");
  const root = makeRepo();
  execFileSync("git", ["checkout", "-qb", "feat"], { cwd: root });
  execFileSync("git", ["config", "user.name", "ann"], { cwd: root });
  execFileSync("git", ["config", "user.email", "ann@example.com"], { cwd: root });
  const commit = (entries: Record<string, number>, date: string, message: string) => {
    write(root, ".zita/baseline.json", BASELINE(entries));
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", message], { cwd: root, env: { ...env(home), GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } });
  };
  write(root, ".zita/zita.json", '{ "version": 1 }\n');
  commit({ "DAT-6": 3, "TST-8": 2 }, "2026-01-02T12:00:00Z", "record the baseline");
  commit({ "DAT-6": 2, "TST-8": 1 }, "2026-01-04T12:00:00Z", "shrink");
  commit({ "DAT-6": 2 }, "2026-01-06T12:00:00Z", "fix the tests");

  // This repo's folder: the lines an older zita logged, then a run logged as zita logs it now, which names the repo.
  const here = repoHome(root, { ZITA_HOME: home });
  mkdirSync(here, { recursive: true });
  writeFileSync(join(here, FINDINGS_LOG), readFileSync(FIXTURE, "utf8"));
  const run: CheckRun = {
    ran: ["DAT-6"],
    roleNotMapped: [],
    unavailable: [],
    findings: [{ check: "DAT-6", blocking: true, message: "a cast <b>bold</b>", file: "src/x.ts", line: 3, subject: { kind: "code", text: '</script><img src="https://evil.example/x.png" onerror="alert(1)">' } }],
    baseline: { kind: "sorted", counts: [{ check: "DAT-6", old: 4, new: 1, drift: 1 }], shown: [], baseRunFailed: [] },
  };
  await logRun(here, await logProvenance(root, here), { stage: "turn-end", size: { files: 1, lines: 3 }, run, outcome: "clean" }, new Date("2026-01-07T09:00:00.000Z"));

  // Another repo, from two checkouts: their folders' repo.json give the same remote URL.
  const other = join(home, "repos", "other-0123456789ab");
  await nameRepo("/somewhere/belidor", other, BELIDOR);
  writeFileSync(join(other, FINDINGS_LOG), SMALL.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const worktree = join(home, "repos", "belidor-wt-0123456789ab");
  await nameRepo("/somewhere/belidor-wt", worktree, BELIDOR);
  await logDecision(worktree, where("wt", "ann"), { stage: "turn-end", check: "SIM-5", blocking: false, decision: "accept", reason: "shared it", title: "SIM-5 copy" }, new Date("2026-01-08T09:00:00.000Z"));
  // A folder with no repo.json, named by its lines: no URL, so by name.
  const byLines = join(home, "repos", "x-0123456789ab");
  await logDecision(byLines, where("main", "bob", { name: "pigen", url: null }), { stage: "turn-end", check: "TST-8", blocking: false, decision: "accept", reason: "ok", title: "TST-8" }, new Date("2026-01-08T09:00:00.000Z"));
  // A folder with old lines only, and no repo.json: a repo of its own, by its folder.
  const old = join(home, "repos", "old-0123456789ab");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, FINDINGS_LOG), JSON.stringify({ type: "decision", time: "2026-01-08T09:00:00.000Z", stage: "edit", check: "SIM-1", decision: "reject", reason: "used by a script" }) + "\n");
  mkdirSync(join(home, "repos", "nolog-0123456789ab", "logs"), { recursive: true });
  return { home, root, here, log: join(here, FINDINGS_LOG) };
}

const report = (cwd: string, home: string, ...args: string[]) => spawnSync(process.execPath, [CLI, "report", ...args], { cwd, encoding: "utf8", env: env(home) });

describe("zita report", () => {
  test("--json prints every repo's log, the check list and the baseline's history, and writes nothing", async () => {
    const { home, root, here, log } = await setup();
    const before = readFileSync(log);
    const result = report(root, home, "--json");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const data = JSON.parse(result.stdout) as ReportData;
    expect(data).toMatchObject({ version: 2, since: null });
    expect(data.checks).toHaveLength(CHECKS.length);
    // This repo's .zita/ gives no statuses: each check's status and measure are not known, and the page says why.
    expect(data.setup).toEqual({ state: "unread", reason: expect.stringContaining("checks.json") });
    expect(data.checks.find((check) => check.id === "DAT-6")).toEqual({
      id: "DAT-6",
      name: "No blind casts",
      protects: "A value's type is proven by parsing or narrowing, never asserted.",
      zone: "DAT",
      skill: "choose-the-right-state",
      reviewed: false,
      status: null,
      measure: null,
    });
    // One entry per repo: two folders with the same URL are one repo, a folder with no repo.json is named by its lines,
    // one that names no repo is its own, by its folder; a folder with no log is left out. This repo has no remote: by name.
    const folder = here.split("/").at(-1)!;
    const name = basename(root);
    expect(data.repos.map((repo) => [repo.key, repo.name, repo.url, repo.folders])).toEqual([
      ["url:git@github.com:acme/belidor.git", "belidor", "git@github.com:acme/belidor.git", ["belidor-wt-0123456789ab", "other-0123456789ab"]],
      ["folder:old-0123456789ab", "old-0123456789ab", null, ["old-0123456789ab"]],
      ["name:pigen", "pigen", null, ["x-0123456789ab"]],
      [`name:${name}`, name, null, [folder]],
    ]);
    expect(data.here).toBe(`name:${name}`);
    expect(data.repos[0]!.decisions.map((decision) => decision.check)).toEqual(["DAT-6", "DAT-6", "DAT-6", "TST-8", "SIM-5"]);
    expect(data.repos[0]!.decisions.at(-1)).toMatchObject({ branch: "wt", developer: "ann <ann@example.com>" });
    const mine = data.repos[3]!;
    // Old lines are read, with what they lack as unknown.
    expect(mine.unreadable).toBe(1);
    expect(mine.runs[0]).toMatchObject({ stage: "turn-end", branch: null, developer: null, commit: null, baseline: null });
    expect(mine.runs.at(-1)).toMatchObject({ branch: "feat", developer: "ann <ann@example.com>", commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(), baseline: { state: "used", counts: [{ check: "DAT-6", old: 4, new: 1, drift: 1 }] } });
    expect(mine.findings.at(-1)).toMatchObject({ check: "DAT-6", file: "src/x.ts", line: 3, id: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect(data.totals.checks.find((row) => row.check === "DAT-6")).toMatchObject({ findings: 10, waived: 1 });
    // The runs say which checks ran: a line that does not say reads as null.
    expect(mine.runs[0]!.ran).toEqual(["DAT-6", "TST-8"]);
    expect(mine.runs.at(-1)!.ran).toEqual(["DAT-6"]);
    expect(data.totals.ranNeverFired).toContainEqual({ check: "DAT-1", runs: 2 });
    expect(data.totals.neverRan).not.toContain("DAT-6");
    expect(data.totals.reviewedOnly).toContain("ARC-17");
    // One point per commit of the baseline, oldest first, with entries and findings per check, and what changed against the commit before.
    expect(data.baseline).toMatchObject({ state: "history", file: ".zita/baseline.json" });
    if (data.baseline.state !== "history") throw new Error("no history");
    const held = (entries: number, change: object) => ({ entries, findings: entries * 2, recordedAt: null, fingerprint: "0123456789abcdef", change });
    const same = (removed: number) => ({ kind: "same", removed, added: 0, withReason: 0 });
    expect(data.baseline.points.map((point) => [point.date, point.message, point.state === "valid" ? point.checks : null, point.state === "valid" ? point.dropped : null])).toEqual([
      ["2026-01-02T12:00:00.000Z", "record the baseline", { "DAT-6": held(3, { kind: "first" }), "TST-8": held(2, { kind: "first" }) }, []],
      ["2026-01-04T12:00:00.000Z", "shrink", { "DAT-6": held(2, same(1)), "TST-8": held(1, same(1)) }, []],
      ["2026-01-06T12:00:00.000Z", "fix the tests", { "DAT-6": held(2, same(0)) }, ["TST-8"]],
    ]);
    // The latest commit's entries per file and check, for the map of where the debt is.
    expect(data.baseline.latest).toEqual({ commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(), files: ["f0.ts", "f1.ts"], counts: [[0, "DAT-6", 1], [1, "DAT-6", 1]] });
    expect(readFileSync(log)).toEqual(before);
    expect(existsSync(join(home, "report.html"))).toBe(false);
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })).toBe("");
  });

  test("--since leaves out the log lines and the baseline's commits before that day", async () => {
    const { home, root } = await setup();
    const data = JSON.parse(report(root, home, "--json", "--since=2026-01-06").stdout) as ReportData;
    expect(data.since).toBe("2026-01-06");
    expect(data.repos.flatMap((repo) => repo.runs.map((run) => run.time.slice(0, 10)))).toEqual(["2026-01-06", "2026-01-06", "2026-01-07"]);
    if (data.baseline.state !== "history") throw new Error("no history");
    expect(data.baseline.points.map((point) => point.message)).toEqual(["fix the tests"]);
    // What changed is still measured against the commit before, even before that day.
    expect(data.baseline.points[0]).toMatchObject({ dropped: ["TST-8"], checks: { "DAT-6": { change: { kind: "same", removed: 0 } } } });
    expect(data.baseline.latest).toMatchObject({ files: ["f0.ts", "f1.ts"] });
  });

  test("writes the page in zita's folder, never in the repo, with the data block and nothing loaded from outside", async () => {
    const { home, root } = await setup();
    const result = report(root, home, "--no-open");
    expect(result.status).toBe(0);
    const file = join(home, "report.html");
    expect(result.stdout.trim()).toBe(`The report is at ${file}.`);
    const page = readFileSync(file, "utf8");
    const block = new RegExp(`<script type="application/json" id="${DATA_BLOCK_ID}">([^<]*)</script>`).exec(page);
    expect(block).not.toBeNull();
    expect((JSON.parse(block![1]!) as ReportData).version).toBe(2);
    // No tag points outside the page, and nothing is fetched by the style or the script: the only URLs are the
    // data: URLs that carry the page's own fonts and dotted rules.
    const tags = page.match(/<[a-z][^>]*>/gi) ?? [];
    expect(tags.filter((tag) => /\s(src|href)\s*=/i.test(tag))).toEqual([]);
    expect(page).not.toMatch(/@import|url\((?!\s*["']?data:)|fetch\(|XMLHttpRequest|<link/i);
    expect(page).toContain('src: url(data:font/woff2;base64,');
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })).toBe("");

    const out = join(makeDir("zita-out-"), "nested", "mine.html");
    expect(report(root, home, "--no-open", "--out", out).stdout.trim()).toBe(`The report is at ${out}.`);
    expect(readFileSync(out, "utf8")).toContain(DATA_BLOCK_ID);
  });

  test("reads each check's status and whether a baseline can measure it from the repo's .zita/, writing nothing", async () => {
    const { home, root } = await setup();
    writeRoles(root);
    write(
      root,
      ".zita/checks.json",
      JSON.stringify({
        checks: {
          "TST-8": { status: "applied" },
          "ARC-17": { status: "applied" },
          "PRD-18": { status: "applied" },
          "DAT-6": { status: "applied" },
          "TST-1": { status: "pending", reason: "no mutation tool yet" },
          "FEA-1": { status: "not-applicable", reason: "one app, no features" },
        },
      }),
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "statuses"], { cwd: root, env: env(home) });
    const data = JSON.parse(report(root, home, "--json").stdout) as ReportData;
    expect(data.setup).toEqual({ state: "read" });
    const of = (id: string) => data.checks.find((check) => check.id === id);
    // zita's own scan records TST-8; a reviewer judges ARC-17 and PRD-18 reads only a change: a baseline never holds them;
    // no scan of zita's records DAT-6, so it waits for a rule.
    expect(of("TST-8")).toMatchObject({ status: "applied", measure: "measurable" });
    expect(of("ARC-17")).toMatchObject({ status: "applied", measure: "judged-only" });
    expect(of("PRD-18")).toMatchObject({ status: "applied", measure: "judged-only" });
    expect(of("DAT-6")).toMatchObject({ status: "applied", measure: "needs-rule" });
    expect(of("TST-1")).toMatchObject({ status: "pending", measure: null });
    expect(of("FEA-1")).toMatchObject({ status: "not-applicable", measure: null });
    expect(of("SIM-1")).toMatchObject({ status: null, measure: null });
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })).toBe("");
  });

  test("works outside a git repo, with every log and no baseline trend", async () => {
    const { home } = await setup();
    const data = JSON.parse(report(makeDir("zita-nogit-"), home, "--json").stdout) as ReportData;
    expect(data.here).toBeNull();
    expect(data.repos).toHaveLength(4);
    expect(data.baseline).toMatchObject({ state: "none", reason: expect.stringContaining("not inside a git repo") });
    expect(data.setup).toEqual({ state: "unread", reason: expect.stringContaining("not inside a git repo") });
  });

  test("a repo whose baseline has no history in git yet still gets the logs, and says why there is no trend", () => {
    const home = makeDir("zita-home-");
    const root = makeRepo();
    write(root, ".zita/baseline.json", BASELINE({ "DAT-6": 1 }));
    const result = report(root, home, "--json");
    expect(result.status).toBe(0);
    expect((JSON.parse(result.stdout) as ReportData).baseline).toMatchObject({ state: "none", reason: expect.stringContaining("could not be read from git") });
  });

  test("refuses arguments that are not its own", () => {
    const result = report(makeDir("zita-nogit-"), makeDir("zita-home-"), "--since=soon");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("The start date must be a day");
  });
});

describe("the report's page", () => {
  test("a finding whose text holds markup is put on the page as text, never as markup", async () => {
    const { home, root } = await setup();
    const page = readFileSync((await writeReport(root, { kind: "page", since: null, out: null, open: false }, { env: env(home) })).file, "utf8");
    // The data block cannot end early or open a tag: every "<" in it is escaped.
    const block = page.slice(page.indexOf(`id="${DATA_BLOCK_ID}">`), page.indexOf("</script>", page.indexOf(`id="${DATA_BLOCK_ID}">`)));
    expect(block).toContain("\\u003c/script>\\u003cimg src=");
    expect(block).not.toContain("<img");
    expect(page).not.toContain('<img src="https://evil.example');
    // The page's code only ever puts the data in as text.
    expect(page).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    expect(page).toContain("textContent");
  });

  test("carries the counting functions it shares with the builder, and its script parses", () => {
    const page = renderReport({
      version: 2,
      generatedAt: DAY_1,
      since: null,
      here: null,
      zones: [],
      checks: [],
      setup: { state: "unread", reason: "none" },
      repos: [],
      baseline: { state: "none", reason: "none" },
      totals: { checks: [], ranNeverFired: [], neverRan: [], reviewedOnly: [] },
    });
    const script = page.slice(page.lastIndexOf("<script>") + "<script>".length, page.lastIndexOf("</script>"));
    for (const name of ["checkRows", "silentChecks", "overruledShare", "keeps", "distanceOf", "calibrationOf", "squarify", "debtTree", "driftOf", "branchesOf", "timelineOf", "frame"]) expect(script).toContain(`function ${name}(`);
    expect(() => new Function(script)).not.toThrow();
  });

  test("opens the page with the opener it is given, and says so when it cannot", async () => {
    const { home, root } = await setup();
    const opened: string[] = [];
    const ok = await writeReport(root, { kind: "page", since: null, out: null, open: true }, { env: env(home), open: async (file) => (opened.push(file), null) });
    expect(ok).toEqual({ file: join(home, "report.html"), opened: { kind: "opened" } });
    expect(opened).toEqual([join(home, "report.html")]);
    const failed = await writeReport(root, { kind: "page", since: null, out: null, open: true }, { env: env(home), open: async () => "no handler" });
    expect(failed.opened).toEqual({ kind: "failed", problem: "no handler" });
  });
});

describe("/zita report", () => {
  test("writes the page and tells the developer where; the agent is given nothing", async () => {
    const { home, root } = await setup();
    const saved = process.env["ZITA_HOME"];
    process.env["ZITA_HOME"] = home;
    try {
      const { default: zita } = await import("../src/index.ts");
      const pi = loadExtension(zita as never);
      const ctx = makeContext(root);
      await pi.commands.get("zita")!("report --no-open", ctx);
      expect(ctx.notifications).toEqual([{ level: "info", message: `The report is at ${join(home, "report.html")}.` }]);
      expect(existsSync(join(home, "report.html"))).toBe(true);
      expect(pi.sent).toEqual([]);
      await pi.commands.get("zita")!("report --json", ctx);
      expect(ctx.notifications.at(-1)).toMatchObject({ level: "error", message: expect.stringContaining("`zita report --json` in a terminal") });
      await pi.commands.get("zita")!("report --since=soon", ctx);
      expect(ctx.notifications.at(-1)).toMatchObject({ level: "error", message: expect.stringContaining("Usage: /zita report") });
    } finally {
      if (saved === undefined) delete process.env["ZITA_HOME"];
      else process.env["ZITA_HOME"] = saved;
    }
  });
});
