/**
 * Counting the findings log and the baseline: how often each check's findings
 * came up, what was decided on them, how far the repo is from the target, and
 * the shapes of the report's charts.
 *
 * The summary (`zita findings`) counts with `counts`; the report's data
 * builder and the report's page count with the rest, under the page's
 * filters. The page carries these functions as they are, in its own script
 * (`REPORT_COUNTING`, then `REPORT_CHARTS`), so the page and the builder
 * count the same way, and the charts' shapes are tested here, not in a
 * browser. So every function here is a plain `function` declaration that
 * reads nothing from outside itself but its arguments and the other
 * functions listed in those two lists, and imports types only: one module,
 * because a function calling an import would not run once copied. None
 * draws: they return numbers, lists and boxes.
 */
import type { BaselineTrend, LatestBaseline, ReportCheck, ReportData, ReportDecision, ReportFinding, ReportRepo, ReportRun, ReportSettlement } from "./report/data.ts";

/** How often findings came up, and what the agent decided on them. */
export interface Counts {
  /** The gate runs that logged a finding, plus the findings the agent decided after an edit. */
  fired: number;
  /** The runs (turn end; commit and push in older logs) that logged a finding. */
  runs: number;
  /** How many times its findings were shown: the findings the runs logged, plus the findings the agent decided after an edit. */
  findings: number;
  /** The different files those findings were in. */
  files: number;
  decided: number;
  accepted: number;
  rejected: number;
  disputed: number;
  /** Disputes settled as wrong here (waived) or right (upheld), by a person or the judge. */
  waived: number;
  upheld: number;
}

/**
 * What one check's (or skill's) lines say. A finding left unfixed is logged
 * again by every run, so gate findings count by the runs that saw them (a run
 * is known by its time and stage, which all its lines share) and the files
 * they were in; `findings` counts every time one was shown. A turn-end
 * decision is on a finding a run already counted; one after an edit was shown
 * on its own. Each decision counts once.
 */
export function counts(
  findings: readonly { time: string; stage: string; file?: string | null | undefined }[],
  decisions: readonly { stage: string; decision: "accept" | "reject" | "dispute" }[],
  settlements: readonly { state: "waived" | "upheld" }[],
): Counts {
  const runs = new Set(findings.map((finding) => `${finding.time} ${finding.stage}`)).size;
  const afterEdit = decisions.filter((decision) => decision.stage === "edit").length;
  return {
    fired: runs + afterEdit,
    runs,
    findings: findings.length + afterEdit,
    files: new Set(findings.flatMap((finding) => (typeof finding.file === "string" ? [finding.file] : []))).size,
    decided: decisions.length,
    accepted: decisions.filter((decision) => decision.decision === "accept").length,
    rejected: decisions.filter((decision) => decision.decision === "reject").length,
    disputed: decisions.filter((decision) => decision.decision === "dispute").length,
    waived: settlements.filter((settlement) => settlement.state === "waived").length,
    upheld: settlements.filter((settlement) => settlement.state === "upheld").length,
  };
}

/**
 * What the report's page narrows to. Each is null for "any". `from` and `to`
 * are days, `YYYY-MM-DD`, both included. `branch` and `developer` take
 * `NOT_KNOWN` for lines that name none.
 */
export interface ReportFilter {
  repo: string | null;
  from: string | null;
  to: string | null;
  zone: string | null;
  stage: string | null;
  branch: string | null;
  developer: string | null;
}

/** The filter that keeps everything. */
export function noFilter(): ReportFilter {
  return { repo: null, from: null, to: null, zone: null, stage: null, branch: null, developer: null };
}

/** How a line with no branch or no developer is named in a filter: an old line, or a detached HEAD. */
export function notKnown(): string {
  return "(none)";
}

/** A check ID's zone: its prefix (`DAT` for `DAT-6`). Null for a line with no check. */
export function zoneOfCheck(check: string | null): string | null {
  return check === null ? null : (check.split("-")[0] ?? null);
}

/**
 * Whether a line of a repo is kept by the filter. A line with no stage (a
 * settlement) is kept only while no stage is picked; a line with no check
 * only while no zone is.
 */
export function keeps(
  filter: ReportFilter,
  repo: string,
  line: { time: string; stage: string | null; check: string | null; branch: string | null; developer: string | null },
): boolean {
  const day = line.time.slice(0, 10);
  return (
    (filter.repo === null || filter.repo === repo) &&
    (filter.from === null || day >= filter.from) &&
    (filter.to === null || day <= filter.to) &&
    (filter.zone === null || zoneOfCheck(line.check) === filter.zone) &&
    (filter.stage === null || line.stage === filter.stage) &&
    (filter.branch === null || (line.branch ?? notKnown()) === filter.branch) &&
    (filter.developer === null || (line.developer ?? notKnown()) === filter.developer)
  );
}

/** One row of the report's checks table. */
export interface CheckRow extends Counts {
  /** A check ID, or null for a reviewer's finding whose title names none of the IDs it covers. */
  check: string | null;
  /** The different findings, by identity (check, file and subject), among the logged lines that carry one; null when none does. */
  distinct: number | null;
  /** The share of decided findings overruled: rejected, or disputed and then waived. Null when none was decided. */
  overruled: number | null;
}

/** The share of a check's decided findings that were overruled, at most 1; null when none was decided. */
export function overruledShare(row: Pick<Counts, "decided" | "rejected" | "waived">): number | null {
  return row.decided === 0 ? null : Math.min(1, (row.rejected + row.waived) / row.decided);
}

/**
 * Per check, what the kept lines of every repo say: a row for each check
 * with a finding, a decision or a settlement kept by the filter, most
 * findings first. Each repo is counted apart, then summed: two repos' runs
 * at the same moment are two runs, and their files are different files.
 */
export function checkRows(data: Pick<ReportData, "repos">, filter: ReportFilter): CheckRow[] {
  type Lines = { findings: ReportFinding[]; decisions: ReportDecision[]; settlements: ReportSettlement[] };
  const groups = new Map<string | null, Map<string, Lines>>();
  const linesOf = (check: string | null, repo: string): Lines => {
    let byRepo = groups.get(check);
    if (byRepo === undefined) {
      byRepo = new Map();
      groups.set(check, byRepo);
    }
    let lines = byRepo.get(repo);
    if (lines === undefined) {
      lines = { findings: [], decisions: [], settlements: [] };
      byRepo.set(repo, lines);
    }
    return lines;
  };
  for (const repo of data.repos) {
    for (const finding of repo.findings) if (keeps(filter, repo.key, finding)) linesOf(finding.check, repo.key).findings.push(finding);
    for (const decision of repo.decisions) if (keeps(filter, repo.key, decision)) linesOf(decision.check, repo.key).decisions.push(decision);
    // A dispute settled again (a person reversing the judge) counts once, at its latest state.
    const latest = new Map<string, ReportSettlement>();
    const unnamed: ReportSettlement[] = [];
    for (const settlement of repo.settlements) {
      if (!keeps(filter, repo.key, { ...settlement, stage: null })) continue;
      if (settlement.id === null) unnamed.push(settlement);
      else if ((latest.get(settlement.id)?.time ?? "") <= settlement.time) latest.set(settlement.id, settlement);
    }
    for (const settlement of [...latest.values(), ...unnamed]) linesOf(settlement.check, repo.key).settlements.push(settlement);
  }
  const rows: CheckRow[] = [];
  for (const [check, byRepo] of groups) {
    const counted: Counts = { fired: 0, runs: 0, findings: 0, files: 0, decided: 0, accepted: 0, rejected: 0, disputed: 0, waived: 0, upheld: 0 };
    const ids = new Set<string>();
    let logged = 0;
    let withId = 0;
    for (const [repo, lines] of byRepo) {
      const mine = counts(lines.findings, lines.decisions, lines.settlements);
      for (const key of Object.keys(counted) as (keyof Counts)[]) counted[key] += mine[key];
      for (const finding of lines.findings) {
        logged += 1;
        if (finding.id === null) continue;
        withId += 1;
        ids.add(`${repo} ${finding.id}`);
      }
    }
    rows.push({ check, ...counted, distinct: logged === 0 ? 0 : withId === 0 ? null : ids.size, overruled: overruledShare(counted) });
  }
  return rows.toSorted((left, right) => right.findings - left.findings || right.decided - left.decided || String(left.check).localeCompare(String(right.check)));
}

/**
 * The checks zita defines, in the filter's zone, that no kept line names (no
 * finding, decision or settlement), split by whether they ran:
 * - `ranNeverFired`: in the `ran` list of some kept run, with how many: the
 *   check ran and found nothing, so the skill works or the check is broken;
 * - `neverRan`: in no kept run's `ran`: not applied here, its zone off, or a
 *   setting or a tool missing;
 * - `reviewedOnly`: in no kept run's `ran`, but judged by one of zita's
 *   reviewers after each edit, which logs nothing when it finds nothing: whether
 *   it ran cannot be told.
 */
export function silentChecks(
  data: Pick<ReportData, "repos"> & { checks: readonly Pick<ReportCheck, "id" | "zone" | "reviewed">[] },
  rows: readonly CheckRow[],
  filter: ReportFilter,
): { ranNeverFired: { check: string; runs: number }[]; neverRan: string[]; reviewedOnly: string[] } {
  const ranIn = new Map<string, number>();
  for (const repo of data.repos)
    for (const run of repo.runs) {
      if (run.ran === null || !keeps({ ...filter, zone: null }, repo.key, { ...run, check: null })) continue;
      for (const check of new Set(run.ran)) ranIn.set(check, (ranIn.get(check) ?? 0) + 1);
    }
  const named = new Set(rows.map((row) => row.check));
  const silent = data.checks.filter((check) => (filter.zone === null || check.zone === filter.zone) && !named.has(check.id));
  return {
    ranNeverFired: silent.flatMap((check) => {
      const runs = ranIn.get(check.id) ?? 0;
      return runs > 0 ? [{ check: check.id, runs }] : [];
    }),
    neverRan: silent.filter((check) => !ranIn.has(check.id) && !check.reviewed).map((check) => check.id),
    reviewedOnly: silent.filter((check) => !ranIn.has(check.id) && check.reviewed).map((check) => check.id),
  };
}

/** The functions the report's page carries, in its own script, to count under its filters. */
export const REPORT_COUNTING = [counts, noFilter, notKnown, zoneOfCheck, keeps, overruledShare, checkRows, silentChecks] as const;

/** Whether a time is in the filter's period. */
export function inPeriod(time: string, filter: Pick<ReportFilter, "from" | "to">): boolean {
  const day = time.slice(0, 10);
  return (filter.from === null || day >= filter.from) && (filter.to === null || day <= filter.to);
}

/** Whether a check counts: in the filter's zone, and the one check `only` when given. */
export function inScope(filter: Pick<ReportFilter, "zone">, only: string | null, check: string): boolean {
  return (filter.zone === null || zoneOfCheck(check) === filter.zone) && (only === null || check === only);
}

/** One commit of the distance line, in a scope: its entries, and what moved them. */
export type DistancePoint = { commit: string; date: string; message: string } & (
  | {
      state: "valid";
      entries: number;
      /** Entries per check in the scope. */
      checks: Record<string, number>;
      /** Checks measured for the first time, and their entries: a neutral jump. */
      first: { checks: string[]; entries: number };
      /** Checks recorded again, and how much that moved the line: a neutral jump. */
      again: { checks: string[]; delta: number };
      /** Checks the commit before held and this one does not. */
      dropped: { checks: string[]; entries: number };
      /** Entries fixed (removed) and added by hand, `withReason` of them with a reason. */
      removed: number;
      added: number;
      withReason: number;
      /** The checks whose entries were fixed or added by hand, most moved first. */
      moved: { check: string; removed: number; added: number }[];
    }
  | { state: "invalid" | "missing"; problem: string | null }
);

/** Whether a commit's line jumps for a neutral reason: checks measured for the first time or recorded again (any, or the one `check`). */
export function neutralAt(point: Extract<DistancePoint, { state: "valid" }>, check: string | null): boolean {
  return check === null ? point.first.checks.length > 0 || point.again.checks.length > 0 : point.first.checks.includes(check) || point.again.checks.includes(check);
}

/** How far a commit's line jumps up for a neutral reason: the entries of checks measured for the first time, and what recording again added. */
export function neutralSize(point: Extract<DistancePoint, { state: "valid" }>): number {
  return point.first.entries + Math.max(0, point.again.delta);
}

/** The distance to the target in a scope: the line in the period, the entries left, and what was fixed and added by hand in the period. */
export interface Distance {
  points: DistancePoint[];
  /** Entries left at the end of the period; null with no valid commit by then. */
  left: number | null;
  /** Entries per check at the end of the period. */
  latestChecks: Record<string, number>;
  fixed: number;
  added: number;
  /** Where the change is counted from: the period's start, else its first commit; null with none. */
  since: string | null;
}

/**
 * The distance in the filter's period and zone, or for the one check `only`.
 * The line is every commit that changed the baseline. Only entries removed
 * and added by hand move the distance; a check measured for the first time,
 * or recorded again, is a neutral jump. Null with no baseline history.
 */
export function distanceOf(baseline: BaselineTrend, filter: Pick<ReportFilter, "zone" | "from" | "to">, only: string | null): Distance | null {
  if (baseline.state !== "history") return null;
  const all: DistancePoint[] = [];
  let before: Record<string, number> | null = null;
  for (const point of baseline.points) {
    const where = { commit: point.commit, date: point.date, message: point.message };
    if (point.state === "invalid") {
      all.push({ ...where, state: "invalid", problem: point.problem });
      continue;
    }
    if (point.state === "missing") {
      all.push({ ...where, state: "missing", problem: null });
      continue;
    }
    const checks: Record<string, number> = {};
    const first = { checks: [] as string[], entries: 0 };
    const again = { checks: [] as string[], delta: 0 };
    const dropped = { checks: [] as string[], entries: 0 };
    let entries = 0;
    let removed = 0;
    let added = 0;
    let withReason = 0;
    const moved: { check: string; removed: number; added: number }[] = [];
    for (const [check, held] of Object.entries(point.checks)) {
      if (!inScope(filter, only, check)) continue;
      checks[check] = held.entries;
      entries += held.entries;
      const change = held.change;
      if (change.kind === "first") {
        first.checks.push(check);
        first.entries += held.entries;
      } else if (change.kind === "re-recorded") {
        again.checks.push(check);
        again.delta += held.entries - (before?.[check] ?? 0);
      } else {
        removed += change.removed;
        added += change.added;
        withReason += change.withReason;
        if (change.removed + change.added > 0) moved.push({ check, removed: change.removed, added: change.added });
      }
    }
    for (const check of point.dropped) {
      const was = before?.[check];
      if (!inScope(filter, only, check) || was === undefined) continue;
      dropped.checks.push(check);
      dropped.entries += was;
    }
    moved.sort((left, right) => right.removed + right.added - (left.removed + left.added) || left.check.localeCompare(right.check));
    all.push({ ...where, state: "valid", entries, checks, first, again, dropped, removed, added, withReason, moved });
    before = checks;
  }
  const points = all.filter((point) => inPeriod(point.date, filter));
  let latest: Extract<DistancePoint, { state: "valid" }> | null = null;
  for (const point of all) if (point.state === "valid" && (filter.to === null || point.date.slice(0, 10) <= filter.to)) latest = point;
  let fixed = 0;
  let addedByHand = 0;
  for (const point of points) {
    if (point.state !== "valid") continue;
    fixed += point.removed;
    addedByHand += point.added;
  }
  return {
    points,
    left: latest === null ? null : latest.entries,
    latestChecks: latest === null ? {} : latest.checks,
    fixed,
    added: addedByHand,
    since: filter.from !== null ? `${filter.from}T00:00:00.000Z` : (points[0]?.date ?? null),
  };
}

/** How much of the target a baseline measures in a zone: measured of measurable, and what is left out of the distance. */
export interface Measured {
  measured: number;
  measurable: number;
  judgedOnly: number;
  needsRule: number;
  pending: number;
}

/** What a baseline measures in the filter's zone: a check is measured when the latest baseline holds it. */
export function measuredOf(checks: readonly ReportCheck[], filter: Pick<ReportFilter, "zone">, latestChecks: Record<string, number>): Measured {
  const mine = checks.filter((check) => filter.zone === null || check.zone === filter.zone);
  return {
    measured: mine.filter((check) => latestChecks[check.id] !== undefined).length,
    measurable: mine.filter((check) => check.measure === "measurable" || latestChecks[check.id] !== undefined).length,
    judgedOnly: mine.filter((check) => check.measure === "judged-only").length,
    needsRule: mine.filter((check) => check.measure === "needs-rule").length,
    pending: mine.filter((check) => check.status === "pending").length,
  };
}

/** One row under the distance line: a zone, or a check of the zone picked. */
export interface DistanceRow {
  /** The zone's ID, or the check's. */
  key: string;
  name: string;
  /** The check, on a check's row; null on a zone's. */
  check: string | null;
  left: number;
  fixed: number;
  added: number;
  /** Its entries at each commit, oldest first; `neutral` where checks were measured for the first time or again. */
  trend: { value: number; neutral: boolean }[];
  measured: number;
  measurable: number;
}

/** The rows under the distance line: one per zone, or, with a zone picked, one per check of it a baseline can measure. Most entries first. */
export function distanceRows(data: Pick<ReportData, "zones" | "checks" | "baseline">, filter: Pick<ReportFilter, "zone" | "from" | "to">): DistanceRow[] {
  const rowOf = (key: string, name: string, scope: Pick<ReportFilter, "zone" | "from" | "to">, only: string | null): DistanceRow => {
    const distance = distanceOf(data.baseline, scope, only);
    const latestChecks = distance === null ? {} : distance.latestChecks;
    const counted = measuredOf(only === null ? data.checks : data.checks.filter((check) => check.id === only), scope, latestChecks);
    const trend: DistanceRow["trend"] = [];
    for (const point of distance === null ? [] : distance.points)
      if (point.state === "valid") trend.push({ value: point.entries, neutral: neutralAt(point, only) });
    return {
      key,
      name,
      check: only,
      left: distance?.left ?? 0,
      fixed: distance?.fixed ?? 0,
      added: distance?.added ?? 0,
      trend,
      measured: counted.measured,
      measurable: counted.measurable,
    };
  };
  const rows =
    filter.zone === null
      ? data.zones.map((zone) => rowOf(zone.id, zone.name, { ...filter, zone: zone.id }, null))
      : data.checks.filter((check) => check.zone === filter.zone).map((check) => rowOf(check.id, check.name, filter, check.id)).filter((row) => row.measurable > 0);
  return rows.toSorted((left, right) => right.left - left.left || left.key.localeCompare(right.key));
}

/** One check on the calibration chart. */
export interface CalibrationDot {
  check: string;
  /** Times its findings were shown. */
  shown: number;
  decided: number;
  /** Rejected, or disputed then waived. */
  overruled: number;
  share: number;
  /** Enough decisions to call it out. */
  solid: boolean;
  /** Shown at least as often as the middle solid check (the lower of two), overruled 3 times in 10 or more, with enough decisions: to calibrate. */
  corner: boolean;
}

/** The decisions a check needs before the calibration chart calls it out. */
export const ENOUGH_DECISIONS = 5;
/** The share overruled from which a check is in the corner to calibrate. */
export const OVERRULED_ENOUGH = 0.3;

/**
 * Checks placed by how often they were shown and how often they were
 * overruled, with the corner to calibrate, those in it worst first, and how
 * many checks with findings were not decided yet.
 */
export function calibrationOf(rows: readonly CheckRow[], enough: number, often: number): { dots: CalibrationDot[]; middle: number | null; first: CalibrationDot[]; undecided: number } {
  const dots: CalibrationDot[] = [];
  for (const row of rows) {
    if (row.check === null || row.decided === 0 || row.findings === 0) continue;
    dots.push({ check: row.check, shown: row.findings, decided: row.decided, overruled: row.rejected + row.waived, share: overruledShare(row) ?? 0, solid: row.decided >= enough, corner: false });
  }
  const shown = dots
    .filter((dot) => dot.solid)
    .map((dot) => dot.shown)
    .toSorted((left, right) => left - right);
  const middle = shown.length === 0 ? null : (shown[Math.floor((shown.length - 1) / 2)] ?? null);
  for (const dot of dots) dot.corner = dot.solid && middle !== null && dot.shown >= middle && dot.share >= often;
  return {
    dots,
    middle,
    first: dots.filter((dot) => dot.corner).toSorted((left, right) => right.overruled - left.overruled || right.share - left.share || left.check.localeCompare(right.check)),
    undecided: rows.filter((row) => row.check !== null && row.decided === 0).length,
  };
}

/** A box of a treemap: its item and where it sits. */
export interface Box<Item> {
  item: Item;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A squarified treemap: boxes whose areas follow the items' values, as square as can be, in order. Items with no value get no box. */
export function squarify<Item extends { value: number }>(items: readonly Item[], x: number, y: number, w: number, h: number): Box<Item>[] {
  const total = items.reduce((sum, item) => sum + Math.max(0, item.value), 0);
  if (total <= 0 || w <= 0 || h <= 0) return [];
  const scale = (w * h) / total;
  const queue = items.filter((item) => item.value > 0).map((item) => ({ item, area: item.value * scale }));
  const worst = (row: readonly { area: number }[], side: number) => {
    const sum = row.reduce((all, one) => all + one.area, 0);
    const areas = row.map((one) => one.area);
    return Math.max((side * side * Math.max(...areas)) / (sum * sum), (sum * sum) / (side * side * Math.min(...areas)));
  };
  const boxes: Box<Item>[] = [];
  let left = x;
  let top = y;
  let width = w;
  let height = h;
  while (queue.length > 0) {
    const side = Math.min(width, height);
    const row = [queue.shift()!];
    while (queue.length > 0 && worst([...row, queue[0]!], side) <= worst(row, side)) row.push(queue.shift()!);
    const sum = row.reduce((all, one) => all + one.area, 0);
    if (width >= height) {
      const across = sum / height;
      let at = top;
      for (const one of row) {
        const tall = one.area / across;
        boxes.push({ item: one.item, x: left, y: at, w: across, h: tall });
        at += tall;
      }
      left += across;
      width -= across;
    } else {
      const tall = sum / width;
      let at = left;
      for (const one of row) {
        const across = one.area / tall;
        boxes.push({ item: one.item, x: at, y: top, w: across, h: tall });
        at += across;
      }
      top += tall;
      height -= tall;
    }
  }
  return boxes;
}

/** A folder or file of the latest baseline, with its entries. */
export interface DebtNode {
  /** Its name: the last path segment, or several when a folder holds only one folder. Empty for the whole repo. */
  name: string;
  /** Its path from the git root; "" for the top, and for findings with no file. */
  path: string;
  entries: number;
  file: boolean;
  kids: DebtNode[];
  /** A file's entries per check. */
  checks: Record<string, number>;
}

/**
 * The latest baseline as a tree of path segments, in the filter's zone or for
 * the one check `only`, most entries first. It knows nothing of any repo's
 * layout: a folder is a path segment. A folder that holds a single folder is
 * shown as one, `a/b`. Findings with no file sit under the top as a file with
 * an empty name.
 */
export function debtTree(latest: LatestBaseline, filter: Pick<ReportFilter, "zone">, only: string | null): DebtNode {
  type Building = { name: string; path: string; entries: number; file: boolean; kids: Map<string, Building>; checks: Record<string, number> };
  const make = (name: string, path: string, file: boolean): Building => ({ name, path, entries: 0, file, kids: new Map(), checks: {} });
  const root = make("", "", false);
  for (const [index, check, entries] of latest.counts) {
    if (!inScope(filter, only, check)) continue;
    const path = latest.files[index] ?? "";
    const parts = path === "" ? [""] : path.split("/");
    let node = root;
    node.entries += entries;
    parts.forEach((part, at) => {
      const file = at === parts.length - 1;
      const key = (file ? "f:" : "d:") + part;
      let kid = node.kids.get(key);
      if (kid === undefined) {
        kid = make(part, parts.slice(0, at + 1).join("/"), file);
        node.kids.set(key, kid);
      }
      kid.entries += entries;
      if (file) kid.checks[check] = (kid.checks[check] ?? 0) + entries;
      node = kid;
    });
  }
  const done = (node: Building): DebtNode => {
    let at = node;
    let name = node.name;
    while (!at.file && at.kids.size === 1 && at.path !== "") {
      const only = [...at.kids.values()][0]!;
      if (only.file) break;
      at = only;
      name = `${name}/${only.name}`;
    }
    return {
      name,
      path: at.path,
      entries: at.entries,
      file: at.file,
      checks: at.checks,
      kids: [...at.kids.values()].map(done).toSorted((left, right) => right.entries - left.entries || left.name.localeCompare(right.name)),
    };
  };
  return done(root);
}

/** The node of the tree at `path`, and the folders above it; the top when the path is not in the tree. */
export function debtAt(tree: DebtNode, path: string | null): { node: DebtNode; trail: DebtNode[] } {
  const trail: DebtNode[] = [];
  let node = tree;
  if (path === null || path === "") return { node, trail };
  for (;;) {
    if (node.path === path) return { node, trail };
    const next = node.kids.find((kid) => kid.path === path || (!kid.file && path.startsWith(`${kid.path}/`)));
    if (next === undefined) return { node: tree, trail: [] };
    trail.push(node);
    node = next;
  }
}

/** A stretch of time on a chart's axis: a day, or a week from Monday. */
export interface Bin {
  start: string;
  end: string;
}

/** The bins from one time to another: days over six weeks or less, else weeks from Monday (UTC). */
export function binsOf(from: string, to: string): { unit: "day" | "week"; bins: Bin[] } {
  const DAY = 86_400_000;
  const start = Date.parse(`${from.slice(0, 10)}T00:00:00.000Z`);
  const end = Date.parse(`${to.slice(0, 10)}T00:00:00.000Z`);
  const week = end - start > 42 * DAY;
  const step = week ? 7 * DAY : DAY;
  let at = week ? start - ((new Date(start).getUTCDay() + 6) % 7) * DAY : start;
  const bins: Bin[] = [];
  for (; at <= end; at += step) bins.push({ start: new Date(at).toISOString(), end: new Date(at + step).toISOString() });
  return { unit: week ? "week" : "day", bins };
}

/** The index of the bin a time falls in; -1 outside them. */
export function binOf(bins: readonly Bin[], time: string): number {
  let low = 0;
  let high = bins.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const bin = bins[middle]!;
    if (time < bin.start) high = middle - 1;
    else if (time >= bin.end) low = middle + 1;
    else return middle;
  }
  return -1;
}

/** One gate run that sorted its findings with the baseline: old, new and drift in the filter's zone. */
export interface GateRun {
  repo: string;
  time: string;
  stage: string;
  branch: string | null;
  outcome: string | null;
  old: number;
  new: number;
  drift: number;
}

/** What got past the ratchet: the runs one by one, newest first, and per bin the latest run of each branch, summed. */
export function driftOf(data: Pick<ReportData, "repos">, filter: ReportFilter): { runs: GateRun[]; unit: "day" | "week"; bins: (Bin & { branches: number; new: number; drift: number; old: number })[] } {
  const runs: GateRun[] = [];
  for (const repo of data.repos)
    for (const run of repo.runs) {
      if (run.baseline === null || run.baseline.counts.length === 0) continue;
      if (!keeps({ ...filter, zone: null }, repo.key, { ...run, check: null })) continue;
      const counted = run.baseline.counts.filter((count) => inScope(filter, null, count.check));
      runs.push({
        repo: repo.key,
        time: run.time,
        stage: run.stage,
        branch: run.branch,
        outcome: run.outcome,
        old: counted.reduce((sum, count) => sum + count.old, 0),
        new: counted.reduce((sum, count) => sum + count.new, 0),
        drift: counted.reduce((sum, count) => sum + count.drift, 0),
      });
    }
  runs.sort((left, right) => left.time.localeCompare(right.time));
  const first = runs[0];
  const last = runs.at(-1);
  if (first === undefined || last === undefined) return { runs, unit: "day", bins: [] };
  const { unit, bins } = binsOf(filter.from ?? first.time, filter.to ?? last.time);
  const latest = bins.map(() => new Map<string, GateRun>());
  for (const run of runs) latest[binOf(bins, run.time)]?.set(`${run.repo} ${run.branch ?? notKnown()}`, run);
  return {
    runs: runs.toReversed(),
    unit,
    bins: bins.map((bin, index) => {
      const kept = [...(latest[index]?.values() ?? [])];
      return { ...bin, branches: kept.length, new: kept.reduce((sum, run) => sum + run.new, 0), drift: kept.reduce((sum, run) => sum + run.drift, 0), old: kept.reduce((sum, run) => sum + run.old, 0) };
    }),
  };
}

/** One branch of one repo, as the branches list shows it. */
export interface BranchRow {
  /** Unique in the report: the repo's key and the branch. */
  key: string;
  repo: string;
  /** Null for lines that name no branch: an old line, or a detached HEAD. */
  branch: string | null;
  /** The developer with the most lines on it, or `notKnown()`. */
  developer: string;
  first: string;
  last: string;
  runs: number;
  /** The latest run's outcome, and its new and drift in the zone. */
  outcome: string | null;
  new: number;
  drift: number;
  accepted: number;
  rejected: number;
  disputed: number;
  waived: number;
  upheld: number;
}

/** A branch's key: its repo and its name, "" for lines that name none. */
export function branchKey(repo: string, branch: string | null): string {
  return `${repo} ${branch ?? ""}`;
}

/** Every branch with a kept line, most recent first; lines that name no branch last. The branch filter is not applied: the list is where a branch is picked. */
export function branchesOf(data: Pick<ReportData, "repos">, filter: ReportFilter): BranchRow[] {
  type Group = BranchRow & { developers: Map<string, number>; latest: ReportRun | null };
  const groups = new Map<string, Group>();
  const scope = { ...filter, branch: null };
  const groupOf = (repo: string, branch: string | null, time: string, developer: string | null): Group => {
    const key = branchKey(repo, branch);
    let group = groups.get(key);
    if (group === undefined) {
      group = { key, repo, branch, developer: notKnown(), first: time, last: time, runs: 0, outcome: null, new: 0, drift: 0, accepted: 0, rejected: 0, disputed: 0, waived: 0, upheld: 0, developers: new Map(), latest: null };
      groups.set(key, group);
    }
    if (time < group.first) group.first = time;
    if (time > group.last) group.last = time;
    const who = developer ?? notKnown();
    group.developers.set(who, (group.developers.get(who) ?? 0) + 1);
    return group;
  };
  for (const repo of data.repos) {
    for (const run of repo.runs) {
      if (!keeps({ ...scope, zone: null }, repo.key, { ...run, check: null })) continue;
      const group = groupOf(repo.key, run.branch, run.time, run.developer);
      group.runs += 1;
      if (group.latest === null || run.time >= group.latest.time) group.latest = run;
    }
    for (const decision of repo.decisions) {
      if (!keeps(scope, repo.key, decision)) continue;
      const group = groupOf(repo.key, decision.branch, decision.time, decision.developer);
      if (decision.decision === "accept") group.accepted += 1;
      else if (decision.decision === "reject") group.rejected += 1;
      else group.disputed += 1;
    }
    for (const settlement of repo.settlements) {
      if (!keeps(scope, repo.key, { ...settlement, stage: null })) continue;
      const group = groupOf(repo.key, settlement.branch, settlement.time, settlement.developer);
      if (settlement.state === "waived") group.waived += 1;
      else group.upheld += 1;
    }
  }
  return [...groups.values()]
    .map(({ developers, latest, ...row }): BranchRow => {
      const counted = (latest?.baseline?.counts ?? []).filter((count) => inScope(filter, null, count.check));
      const top = [...developers.entries()].toSorted((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0];
      return {
        ...row,
        developer: top?.[0] ?? notKnown(),
        outcome: latest?.outcome ?? null,
        new: counted.reduce((sum, count) => sum + count.new, 0),
        drift: counted.reduce((sum, count) => sum + count.drift, 0),
      };
    })
    .toSorted((left, right) => Number(left.branch === null) - Number(right.branch === null) || right.last.localeCompare(left.last) || left.key.localeCompare(right.key));
}

/** One run of a branch: the findings that appeared and went away since the run before, those unchanged, and what was decided and settled until the next run. */
export interface TimelineStep {
  run: ReportRun;
  appeared: ReportFinding[];
  gone: ReportFinding[];
  unchanged: ReportFinding[];
  decisions: ReportDecision[];
  settlements: ReportSettlement[];
}

/** A finding as the same from one run to the next: its ID, else its check, file and message. */
export function sameFinding(finding: Pick<ReportFinding, "id" | "check" | "file" | "message">): string {
  return finding.id ?? `${finding.check} ${finding.file ?? ""} ${finding.message ?? ""}`;
}

/** One branch of one repo, run by run, oldest first, and the decisions taken before its first run. Null when the repo is not in the data. */
export function timelineOf(data: Pick<ReportData, "repos">, repoKey: string, branch: string | null, filter: ReportFilter): { steps: TimelineStep[]; before: ReportDecision[] } | null {
  const repo: ReportRepo | undefined = data.repos.find((known) => known.key === repoKey);
  if (repo === undefined) return null;
  const scope = { ...filter, repo: null, branch: null };
  const mine = <Line extends { branch: string | null }>(line: Line) => line.branch === branch;
  const runs = repo.runs.filter((run) => mine(run) && keeps({ ...scope, zone: null }, repo.key, { ...run, check: null })).toSorted((left, right) => left.time.localeCompare(right.time));
  const findings = repo.findings.filter((finding) => mine(finding) && keeps(scope, repo.key, finding));
  const decisions = repo.decisions.filter((decision) => mine(decision) && keeps(scope, repo.key, decision)).toSorted((left, right) => left.time.localeCompare(right.time));
  const settlements = repo.settlements.filter((settlement) => mine(settlement) && keeps(scope, repo.key, { ...settlement, stage: null }));
  let before = new Map<string, ReportFinding>();
  const steps = runs.map((run, index): TimelineStep => {
    const shown = findings.filter((finding) => finding.time === run.time && finding.stage === run.stage);
    const now = new Map(shown.map((finding) => [sameFinding(finding), finding]));
    const step = {
      run,
      appeared: shown.filter((finding) => !before.has(sameFinding(finding))),
      gone: [...before.entries()].filter(([key]) => !now.has(key)).map(([, finding]) => finding),
      unchanged: shown.filter((finding) => before.has(sameFinding(finding))),
      decisions: [] as ReportDecision[],
      settlements: [] as ReportSettlement[],
    };
    const until = runs[index + 1]?.time ?? null;
    const between = (time: string) => time >= run.time && (until === null || time < until);
    step.decisions = decisions.filter((decision) => between(decision.time));
    step.settlements = settlements.filter((settlement) => between(settlement.time)).toSorted((left, right) => left.time.localeCompare(right.time));
    before = now;
    return step;
  });
  const start = runs[0]?.time ?? null;
  return { steps, before: decisions.filter((decision) => start === null || decision.time < start) };
}

/** A check over time, on one axis: its entries in the baseline, and per bin the findings shown and the decisions by kind. */
export interface CheckStory {
  /** The check, or null for the findings whose check is not known. */
  check: string | null;
  findings: ReportFinding[];
  decisions: ReportDecision[];
  settlements: ReportSettlement[];
  distance: Distance | null;
  /** The axis, from the first line or commit to the last; null with none. */
  axis: { unit: "day" | "week"; bins: Bin[] } | null;
  shown: number[];
  decided: { accept: number; reject: number; dispute: number }[];
}

/** One check's story under the filter (`check` null: the findings whose check is not known). */
export function checkStoryOf(data: Pick<ReportData, "repos" | "baseline">, check: string | null, filter: ReportFilter): CheckStory {
  const findings: ReportFinding[] = [];
  const decisions: ReportDecision[] = [];
  const settlements: ReportSettlement[] = [];
  for (const repo of data.repos) {
    for (const line of repo.findings) if (line.check === check && keeps(filter, repo.key, line)) findings.push(line);
    for (const line of repo.decisions) if (line.check === check && keeps(filter, repo.key, line)) decisions.push(line);
    for (const line of repo.settlements) if (line.check === check && keeps(filter, repo.key, { ...line, stage: null })) settlements.push(line);
  }
  const distance = check === null ? null : distanceOf(data.baseline, filter, check);
  const times = [...findings.map((line) => line.time), ...decisions.map((line) => line.time), ...(distance?.points ?? []).map((point) => point.date)].toSorted();
  const first = times[0];
  const last = times.at(-1);
  const axis = first === undefined || last === undefined ? null : binsOf(filter.from ?? first, filter.to ?? last);
  const shown = (axis?.bins ?? []).map(() => 0);
  const decided = (axis?.bins ?? []).map(() => ({ accept: 0, reject: 0, dispute: 0 }));
  if (axis !== null) {
    for (const line of findings) {
      const at = binOf(axis.bins, line.time);
      if (at >= 0) shown[at] = (shown[at] ?? 0) + 1;
    }
    for (const line of decisions) {
      const bin = decided[binOf(axis.bins, line.time)];
      if (bin !== undefined) bin[line.decision] += 1;
    }
  }
  return { check, findings, decisions, settlements, distance, axis, shown, decided };
}

/** Where a check stands, as one word: whether it fired, ran silent, or why not. */
export type CheckState = "fired" | "ran, never fired" | "never ran" | "reviewers only" | "pending" | "not applicable" | "no status";

/** A check's state under the filter, from its status, its row and the silent checks. */
export function checkStateOf(check: Pick<ReportCheck, "id" | "status">, row: CheckRow | undefined, silent: { ranNeverFired: readonly { check: string }[]; reviewedOnly: readonly string[] }): CheckState {
  if (check.status === "pending") return "pending";
  if (check.status === "not-applicable") return "not applicable";
  if (row !== undefined && (row.findings > 0 || row.decided > 0)) return "fired";
  if (silent.ranNeverFired.some((ran) => ran.check === check.id)) return "ran, never fired";
  if (silent.reviewedOnly.includes(check.id)) return "reviewers only";
  return check.status === null ? "no status" : "never ran";
}

/** A small trend in `cells` block characters on its own scale, each cell the latest value of its stretch; `neutral` marks a cell where a neutral jump happened. */
export function sparkCells(values: readonly { value: number; neutral: boolean }[], cells: number): { char: string; neutral: boolean }[] {
  if (values.length === 0 || cells <= 0) return [];
  const taken =
    values.length <= cells
      ? values
      : Array.from({ length: cells }, (_, index) => {
          const from = Math.floor((index * values.length) / cells);
          const to = Math.max(from + 1, Math.floor(((index + 1) * values.length) / cells));
          const stretch = values.slice(from, to);
          return { value: stretch.at(-1)!.value, neutral: stretch.some((one) => one.neutral) };
        });
  const low = Math.min(...taken.map((one) => one.value));
  const high = Math.max(...taken.map((one) => one.value));
  const steps = "▁▂▃▄▅▆▇█";
  return taken.map((one) => ({ char: high === low ? "▄" : steps.charAt(Math.round(((one.value - low) / (high - low)) * 7)), neutral: one.neutral }));
}

/** A bar of `cells` character cells for `value` out of `max`: how many eighths of a cell it fills (never none above 0), and the cells left empty. */
export function barCells(value: number, max: number, cells: number): { eighths: number; rest: number } {
  const eighths = max <= 0 || value <= 0 ? 0 : Math.max(1, Math.round((Math.min(value, max) / max) * cells * 8));
  return { eighths, rest: cells - Math.ceil(eighths / 8) };
}

/** The top of a chart's scale: the first round number at or above the value. */
export function niceTop(value: number): number {
  if (value <= 4) return 4;
  const power = Math.pow(10, Math.floor(Math.log10(value)));
  for (const step of [1, 1.2, 1.6, 2, 2.4, 3, 4, 5, 6, 8, 10]) if (step * power >= value) return step * power;
  return 10 * power;
}

/** The bottom of a chart's scale: zero when the lowest value is in its bottom quarter, else a round number below it, so a small change stays visible; always below `top`. */
export function niceBottom(value: number, top: number): number {
  if (value <= top * 0.25) return 0;
  const step = Math.pow(10, Math.floor(Math.log10(top))) / 2;
  const bottom = Math.floor(value / step) * step;
  // A flat line at a round number: keep room under it, so the scale never has no height.
  return bottom < top ? bottom : Math.max(0, top - 2 * step);
}

/** The functions the report's page carries, in its own script, after `REPORT_COUNTING`, to shape its charts. */
export const REPORT_CHARTS = [
  inPeriod,
  inScope,
  distanceOf,
  neutralAt,
  neutralSize,
  measuredOf,
  distanceRows,
  calibrationOf,
  squarify,
  debtTree,
  debtAt,
  binsOf,
  binOf,
  driftOf,
  branchKey,
  branchesOf,
  sameFinding,
  timelineOf,
  checkStoryOf,
  checkStateOf,
  sparkCells,
  barCells,
  niceTop,
  niceBottom,
] as const;
