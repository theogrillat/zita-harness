import { describe, expect, test } from "vitest";
import { checkRows, noFilter, REPORT_COUNTING, silentChecks, type ReportFilter } from "../src/findings-counts.ts";
import { parseLog } from "../src/findings-log.ts";
import {
  barCells,
  binOf,
  binsOf,
  branchesOf,
  calibrationOf,
  checkStateOf,
  checkStoryOf,
  debtAt,
  debtTree,
  distanceOf,
  distanceRows,
  driftOf,
  measuredOf,
  niceBottom,
  niceTop,
  REPORT_CHARTS,
  sparkCells,
  squarify,
  timelineOf,
} from "../src/findings-counts.ts";
import { reportRecords, type BaselinePoint, type BaselineTrend, type ReportCheck, type ReportRepo, type SectionChange } from "../src/report/data.ts";

const filter = (patch: Partial<ReportFilter> = {}): ReportFilter => ({ ...noFilter(), ...patch });
const same = (removed = 0, added = 0, withReason = 0): SectionChange => ({ kind: "same", removed, added, withReason });
const held = (entries: number, change: SectionChange) => ({ entries, findings: entries, recordedAt: null, fingerprint: "0123456789abcdef", change });
const point = (commit: string, date: string, checks: BaselinePoint extends infer P ? (P extends { state: "valid"; checks: infer C } ? C : never) : never, dropped: string[] = []): BaselinePoint => ({
  commit,
  date,
  message: `commit ${commit}`,
  state: "valid",
  checks,
  dropped,
});

/** A baseline's history: recorded, then more checks measured, then a fix and an entry added by hand, an invalid commit, a re-record and a check dropped. */
const HISTORY: BaselineTrend = {
  state: "history",
  file: ".zita/baseline.json",
  latest: null,
  points: [
    point("a", "2026-01-02T10:00:00.000Z", { "DAT-6": held(10, { kind: "first" }), "TST-8": held(20, { kind: "first" }) }),
    point("b", "2026-01-03T10:00:00.000Z", { "DAT-6": held(10, same()), "TST-8": held(20, same()), "TST-4": held(30, { kind: "first" }) }),
    point("c", "2026-01-05T10:00:00.000Z", { "DAT-6": held(7, same(4, 1, 1)), "TST-8": held(20, same()), "TST-4": held(28, same(2)) }),
    { commit: "d", date: "2026-01-06T10:00:00.000Z", message: "a conflict", state: "invalid", problem: "merge conflict markers" },
    point("e", "2026-01-08T10:00:00.000Z", { "DAT-6": held(9, { kind: "re-recorded" }), "TST-4": held(28, same()) }, ["TST-8"]),
  ],
};

describe("the distance to the target", () => {
  test("only fixes and entries added by hand move it; checks measured for the first time or again are neutral jumps", () => {
    const distance = distanceOf(HISTORY, filter(), null)!;
    expect(distance.left).toBe(37);
    expect(distance.fixed).toBe(6);
    expect(distance.added).toBe(1);
    expect(distance.since).toBe("2026-01-02T10:00:00.000Z");
    const valid = distance.points.filter((p) => p.state === "valid");
    expect(valid.map((p) => p.entries)).toEqual([30, 60, 55, 37]);
    expect(valid[1]).toMatchObject({ first: { checks: ["TST-4"], entries: 30 }, removed: 0 });
    expect(valid[2]).toMatchObject({ removed: 6, added: 1, withReason: 1, moved: [{ check: "DAT-6", removed: 4, added: 1 }, { check: "TST-4", removed: 2, added: 0 }] });
    // DAT-6 recorded again: +2 against the commit before; TST-8 dropped with its 20 entries.
    expect(valid[3]).toMatchObject({ again: { checks: ["DAT-6"], delta: 2 }, dropped: { checks: ["TST-8"], entries: 20 } });
    expect(distance.points.find((p) => p.commit === "d")).toMatchObject({ state: "invalid", problem: "merge conflict markers" });
  });

  test("follows the period, the zone and one check; the entries left are those at the period's end", () => {
    expect(distanceOf(HISTORY, filter({ zone: "TST" }), null)).toMatchObject({ left: 28, fixed: 2, added: 0 });
    expect(distanceOf(HISTORY, filter(), "DAT-6")).toMatchObject({ left: 9, fixed: 4, added: 1 });
    const early = distanceOf(HISTORY, filter({ to: "2026-01-04" }), null)!;
    expect(early.left).toBe(60);
    expect(early.points.map((p) => p.commit)).toEqual(["a", "b"]);
    const late = distanceOf(HISTORY, filter({ from: "2026-01-05" }), null)!;
    expect(late).toMatchObject({ left: 37, fixed: 6, since: "2026-01-05T00:00:00.000Z" });
    expect(distanceOf({ state: "none", reason: "no baseline" }, filter(), null)).toBeNull();
  });

  test("measured counts against what a baseline can measure here, and says what is left out", () => {
    const check = (id: string, status: ReportCheck["status"], measure: ReportCheck["measure"]): ReportCheck => ({ id, name: id, protects: "", zone: id.split("-")[0]!, skill: "", reviewed: false, status, measure });
    const checks = [check("DAT-6", "applied", "measurable"), check("TST-4", "applied", "measurable"), check("TST-9", "applied", "measurable"), check("DAT-7", "applied", "judged-only"), check("DAT-2", "applied", "needs-rule"), check("TST-1", "pending", null)];
    expect(measuredOf(checks, filter(), { "DAT-6": 7, "TST-4": 28 })).toEqual({ measured: 2, measurable: 3, judgedOnly: 1, needsRule: 1, pending: 1 });
    expect(measuredOf(checks, filter({ zone: "TST" }), { "TST-4": 28 })).toEqual({ measured: 1, measurable: 2, judgedOnly: 0, needsRule: 0, pending: 1 });
    // One row per zone; under a zone, one per check of it a baseline can measure.
    const data = { zones: [{ id: "DAT", name: "data and state" }, { id: "TST", name: "tests" }], checks, baseline: HISTORY };
    expect(distanceRows(data, filter()).map((row) => [row.key, row.left, row.fixed, row.measured, row.measurable])).toEqual([
      ["TST", 28, 2, 1, 2],
      ["DAT", 9, 4, 1, 1],
    ]);
    expect(distanceRows(data, filter()).find((row) => row.key === "TST")!.trend).toEqual([
      { value: 20, neutral: true },
      { value: 50, neutral: true },
      { value: 48, neutral: false },
      { value: 28, neutral: false },
    ]);
    expect(distanceRows(data, filter({ zone: "TST" })).map((row) => [row.key, row.check, row.left])).toEqual([
      ["TST-4", "TST-4", 28],
      ["TST-9", "TST-9", 0],
    ]);
  });
});

/** A log line, in the shape zita writes it. */
const line = (type: string, time: string, fields: object) => JSON.stringify({ type, time, ...fields });
const repoOf = (key: string, lines: string[]): ReportRepo => ({ key, name: key, url: null, folders: [key], unreadable: 0, ...reportRecords(parseLog(lines.join("\n")).records) });
const T1 = "2026-01-05T10:00:00.000Z";
const T2 = "2026-01-05T11:00:00.000Z";
const T3 = "2026-01-06T09:00:00.000Z";
const ann = { developer: { name: "ann", email: "ann@example.com" } };
const bob = { developer: { name: "bob", email: "bob@example.com" } };
const used = (counts: { check: string; old: number; new: number; drift: number }[]) => ({ baseline: { state: "used", counts } });
const cast = (text: string) => ({ subject: { kind: "code", text } });
/** Two branches over two days: feat (ann) fires DAT-6 twice then fixes one; main (bob) with drift; an old line with no branch. */
const LOG = repoOf("r", [
  line("run", T1, { stage: "turn-end", outcome: "sent-back", branch: "feat", ...ann, ...used([{ check: "DAT-6", old: 5, new: 2, drift: 0 }]) }),
  line("finding", T1, { stage: "turn-end", check: "DAT-6", file: "a.ts", message: "cast", branch: "feat", ...ann, ...cast("x as A") }),
  line("finding", T1, { stage: "turn-end", check: "DAT-6", file: "b.ts", message: "cast", branch: "feat", ...ann, ...cast("y as B") }),
  line("decision", "2026-01-05T10:01:00.000Z", { stage: "turn-end", check: "DAT-6", decision: "accept", reason: "fixing", branch: "feat", ...ann }),
  line("decision", "2026-01-05T10:02:00.000Z", { stage: "turn-end", check: "DAT-6", decision: "dispute", reason: "parsed above", branch: "feat", ...ann }),
  line("settlement", "2026-01-05T10:03:00.000Z", { check: "DAT-6", state: "waived", settledBy: "judge", branch: "feat", ...ann }),
  line("run", T2, { stage: "turn-end", outcome: "left-standing", branch: "feat", ...ann, ...used([{ check: "DAT-6", old: 5, new: 1, drift: 0 }]) }),
  line("finding", T2, { stage: "turn-end", check: "DAT-6", file: "b.ts", message: "cast", branch: "feat", ...ann, ...cast("y as B") }),
  line("run", T3, { stage: "push", outcome: "recorded", branch: "main", ...bob, ...used([{ check: "TST-8", old: 2, new: 0, drift: 3 }]) }),
  line("run", "2026-01-06T09:30:00.000Z", { stage: "push", outcome: "clean", branch: "main", ...bob, ...used([{ check: "TST-8", old: 2, new: 0, drift: 1 }]) }),
  line("decision", T3, { stage: "edit", check: "TST-8", decision: "reject", reason: "it is fine", branch: "main", ...bob }),
  line("decision", T3, { stage: "edit", check: "SIM-5", decision: "accept", reason: "old line" }),
]);

describe("the charts of the log", () => {
  test("drift and new are counted once per branch per bin: the latest run of each", () => {
    const drift = driftOf({ repos: [LOG] }, filter());
    expect(drift.unit).toBe("day");
    expect(drift.runs.map((run) => run.time)).toEqual(["2026-01-06T09:30:00.000Z", T3, T2, T1]);
    expect(drift.bins.map((bin) => [bin.start.slice(0, 10), bin.branches, bin.new, bin.drift, bin.old])).toEqual([
      ["2026-01-05", 1, 1, 0, 5],
      ["2026-01-06", 1, 0, 1, 2],
    ]);
    expect(driftOf({ repos: [LOG] }, filter({ zone: "TST" })).bins.map((bin) => bin.new + bin.drift)).toEqual([0, 1]);
    expect(driftOf({ repos: [] }, filter())).toEqual({ runs: [], unit: "day", bins: [] });
  });

  test("a period longer than six weeks is binned by week, from Monday", () => {
    const { unit, bins } = binsOf("2026-01-07T12:00:00.000Z", "2026-03-30T00:00:00.000Z");
    expect(unit).toBe("week");
    expect(bins[0]!.start).toBe("2026-01-05T00:00:00.000Z");
    expect(binOf(bins, "2026-01-11T23:59:00.000Z")).toBe(0);
    expect(binOf(bins, "2026-01-12T00:00:00.000Z")).toBe(1);
    expect(binOf(bins, "2025-12-31T00:00:00.000Z")).toBe(-1);
    expect(binsOf(T1, T3)).toMatchObject({ unit: "day", bins: [{ start: "2026-01-05T00:00:00.000Z" }, { start: "2026-01-06T00:00:00.000Z" }] });
  });

  test("the branches list: most recent first, lines with no branch last, with the latest run and the decisions", () => {
    const rows = branchesOf({ repos: [LOG] }, filter());
    expect(rows.map((row) => [row.branch, row.developer, row.runs, row.outcome, row.new, row.drift])).toEqual([
      ["main", "bob <bob@example.com>", 2, "clean", 0, 1],
      ["feat", "ann <ann@example.com>", 2, "left-standing", 1, 0],
      [null, "(none)", 0, null, 0, 0],
    ]);
    expect(rows[1]).toMatchObject({ accepted: 1, disputed: 1, waived: 1, first: T1, last: T2 });
    // The branch filter does not narrow the list: it is where a branch is picked.
    expect(branchesOf({ repos: [LOG] }, filter({ branch: "feat" }))).toHaveLength(3);
  });

  test("a branch run by run: what appeared, what went away, what stayed, and the decisions until the next run", () => {
    const timeline = timelineOf({ repos: [LOG] }, "r", "feat", filter())!;
    expect(timeline.steps).toHaveLength(2);
    const [first, second] = timeline.steps;
    expect(first!.appeared.map((f) => f.file)).toEqual(["a.ts", "b.ts"]);
    expect(first!.decisions.map((d) => d.decision)).toEqual(["accept", "dispute"]);
    expect(first!.settlements.map((s) => s.state)).toEqual(["waived"]);
    expect(second!.appeared).toEqual([]);
    expect(second!.gone.map((f) => f.file)).toEqual(["a.ts"]);
    expect(second!.unchanged.map((f) => f.file)).toEqual(["b.ts"]);
    expect(timelineOf({ repos: [LOG] }, "r", null, filter())!.before.map((d) => d.check)).toEqual(["SIM-5"]);
    expect(timelineOf({ repos: [LOG] }, "elsewhere", "feat", filter())).toBeNull();
  });

  test("a check over time: findings shown and decisions per bin, and its entries in the baseline", () => {
    const story = checkStoryOf({ repos: [LOG], baseline: HISTORY }, "DAT-6", filter());
    expect(story.axis!.unit).toBe("day");
    expect(story.shown.slice(0, 4)).toEqual([0, 0, 0, 3]);
    expect(story.decided[3]).toEqual({ accept: 1, reject: 0, dispute: 1 });
    expect(story.settlements).toHaveLength(1);
    expect(story.distance!.left).toBe(9);
  });

  test("the calibration chart: hollow under enough decisions, the corner to calibrate, and the undecided counted", () => {
    const row = (check: string, findings: number, decided: number, rejected: number, waived = 0) => ({ check, findings, decided, rejected, waived, fired: 0, runs: 0, files: 0, accepted: 0, disputed: 0, upheld: 0, distinct: null, overruled: null });
    const rows = [row("A-1", 500, 20, 10), row("A-2", 400, 10, 1), row("A-3", 50, 9, 6), row("A-4", 900, 3, 3), row("A-5", 300, 6, 1, 2), row("A-6", 40, 0, 0)];
    const chart = calibrationOf(rows, 5, 0.3);
    expect(chart.middle).toBe(300);
    expect(chart.dots.find((dot) => dot.check === "A-4")).toMatchObject({ solid: false, corner: false, share: 1 });
    expect(chart.dots.find((dot) => dot.check === "A-3")).toMatchObject({ solid: true, corner: false });
    expect(chart.first.map((dot) => [dot.check, dot.overruled, dot.decided])).toEqual([
      ["A-1", 10, 20],
      ["A-5", 3, 6],
    ]);
    expect(chart.undecided).toBe(1);
    expect(calibrationOf([], 5, 0.3)).toEqual({ dots: [], middle: null, first: [], undecided: 0 });
  });

  test("each check's state: fired, ran and never fired, reviewers only, never ran, or its status", () => {
    const rows = checkRows({ repos: [LOG] }, filter());
    const checks = ["DAT-6", "TST-8", "ARC-2", "DAT-7", "TST-1"].map((id) => ({ id, name: id, zone: id.split("-")[0]!, skill: "", reviewed: id === "DAT-7" }));
    const silent = silentChecks({ repos: [LOG], checks }, rows, filter());
    const state = (id: string, status: ReportCheck["status"] = "applied") => checkStateOf({ id, status }, rows.find((row) => row.check === id), silent);
    expect(state("DAT-6")).toBe("fired");
    expect(state("DAT-7")).toBe("reviewers only");
    expect(state("ARC-2")).toBe("never ran");
    expect(state("TST-1", "pending")).toBe("pending");
    expect(state("ARC-2", null)).toBe("no status");
  });
});

describe("the debt map", () => {
  const LATEST = {
    commit: "e",
    files: ["web/src/a.ts", "web/src/b.ts", "api/x/y.py", ""],
    counts: [
      [0, "TST-4", 5],
      [0, "DAT-6", 1],
      [1, "TST-4", 2],
      [2, "TST-4", 3],
      [3, "SIM-5", 4],
    ] as [number, string, number][],
  };

  test("groups by path segments only, a folder holding one folder shown as one, and findings with no file at the top", () => {
    const tree = debtTree(LATEST, filter(), null);
    expect(tree.entries).toBe(15);
    expect(tree.kids.map((kid) => [kid.name, kid.path, kid.entries, kid.file])).toEqual([
      ["web/src", "web/src", 8, false],
      ["", "", 4, true],
      ["api/x", "api/x", 3, false],
    ]);
    expect(tree.kids[0]!.kids.map((kid) => [kid.name, kid.entries, kid.checks])).toEqual([
      ["a.ts", 6, { "TST-4": 5, "DAT-6": 1 }],
      ["b.ts", 2, { "TST-4": 2 }],
    ]);
    expect(debtTree(LATEST, filter({ zone: "TST" }), null).entries).toBe(10);
    expect(debtTree(LATEST, filter(), "DAT-6").kids.map((kid) => kid.path)).toEqual(["web/src"]);
  });

  test("a path opens its node with the folders above it; an unknown path opens the top", () => {
    const tree = debtTree(LATEST, filter(), null);
    expect(debtAt(tree, "web/src/a.ts")).toMatchObject({ node: { path: "web/src/a.ts", entries: 6 }, trail: [{ path: "" }, { path: "web/src" }] });
    expect(debtAt(tree, "nowhere").node).toBe(tree);
    expect(debtAt(tree, null).trail).toEqual([]);
  });

  test("a squarified treemap gives each item an area in proportion, inside the box", () => {
    const boxes = squarify([{ value: 6 }, { value: 3 }, { value: 2 }, { value: 1 }, { value: 0 }], 10, 20, 120, 60);
    expect(boxes).toHaveLength(4);
    const area = (box: { w: number; h: number }) => box.w * box.h;
    expect(boxes.reduce((sum, box) => sum + area(box), 0)).toBeCloseTo(7200);
    expect(area(boxes[0]!) / area(boxes[1]!)).toBeCloseTo(2);
    for (const box of boxes) {
      expect(box.x).toBeGreaterThanOrEqual(10 - 1e-9);
      expect(box.y).toBeGreaterThanOrEqual(20 - 1e-9);
      expect(box.x + box.w).toBeLessThanOrEqual(130 + 1e-9);
      expect(box.y + box.h).toBeLessThanOrEqual(80 + 1e-9);
    }
    expect(squarify([{ value: 0 }], 0, 0, 10, 10)).toEqual([]);
  });
});

describe("small marks and scales", () => {
  test("a small trend in block characters, on its own scale, the last value of each stretch, neutral cells marked", () => {
    expect(sparkCells([{ value: 0, neutral: false }, { value: 7, neutral: true }, { value: 14, neutral: false }], 8).map((cell) => cell.char).join("")).toBe("▁▅█");
    expect(sparkCells([{ value: 3, neutral: false }, { value: 3, neutral: false }], 8).map((cell) => cell.char).join("")).toBe("▄▄");
    const long = Array.from({ length: 20 }, (_, index) => ({ value: index, neutral: index === 5 }));
    const cells = sparkCells(long, 4);
    expect(cells).toHaveLength(4);
    expect(cells.map((cell) => cell.neutral)).toEqual([false, true, false, false]);
    expect(sparkCells([], 4)).toEqual([]);
  });

  test("a bar in eighths of a cell, never empty above zero", () => {
    expect(barCells(10, 10, 4)).toEqual({ eighths: 32, rest: 0 });
    expect(barCells(5, 10, 4)).toEqual({ eighths: 16, rest: 2 });
    expect(barCells(3, 10, 4)).toEqual({ eighths: 10, rest: 2 });
    expect(barCells(1, 1000, 4)).toEqual({ eighths: 1, rest: 3 });
    expect(barCells(0, 10, 4)).toEqual({ eighths: 0, rest: 4 });
  });

  test("round scale ends", () => {
    expect(niceTop(23677)).toBe(24000);
    expect(niceTop(3)).toBe(4);
    expect(niceBottom(5000, 24000)).toBe(0);
    expect(niceBottom(9558, 24000)).toBe(5000);
    expect(niceBottom(17912, 20000)).toBe(15000);
    // A flat line at a round number keeps room under it.
    expect(niceBottom(20, niceTop(20))).toBeLessThan(20);
  });
});

describe("the page's copies", () => {
  test("the chart functions read nothing but their arguments and the carried functions: they run on their own", () => {
    const source = [...REPORT_COUNTING, ...REPORT_CHARTS].map((fn) => fn.toString()).join("\n\n");
    const run = new Function("repos", `${source}\nreturn branchesOf({ repos }, noFilter()).map((row) => row.branch);`) as (repos: ReportRepo[]) => (string | null)[];
    expect(run([LOG])).toEqual(["main", "feat", null]);
    const distance = new Function("baseline", `${source}\nreturn distanceOf(baseline, noFilter(), null).left;`) as (baseline: BaselineTrend) => number;
    expect(distance(HISTORY)).toBe(37);
  });
});
