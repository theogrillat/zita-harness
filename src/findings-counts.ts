/**
 * Counting the findings log: how often each check's findings came up, and
 * what was decided on them.
 *
 * The summary (`zita findings`) counts with `counts`; the report's data
 * builder and the report's page count with the rest, under the page's
 * filters. The page carries these functions as they are, in its own script
 * (`REPORT_COUNTING`), so the page and the builder count the same way. So
 * every function here is a plain `function` declaration that reads nothing
 * from outside itself but its arguments and the other functions listed in
 * `REPORT_COUNTING`, and imports types only.
 */
import type { ReportData, ReportDecision, ReportFinding, ReportSettlement } from "./report/data.ts";

/** How often findings came up, and what the agent decided on them. */
export interface Counts {
  /** The gate runs that logged a finding, plus the findings the agent decided after an edit. */
  fired: number;
  /** The runs (turn end, commit, push) that logged a finding. */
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
  data: Pick<ReportData, "repos" | "checks">,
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

/** The checks most often overruled: by share, then by how many, among those with a decided finding. */
export function mostOverruled(rows: readonly CheckRow[], limit: number): CheckRow[] {
  return rows
    .filter((row) => row.overruled !== null && row.rejected + row.waived > 0)
    .toSorted((left, right) => (right.overruled ?? 0) - (left.overruled ?? 0) || right.rejected + right.waived - (left.rejected + left.waived))
    .slice(0, limit);
}

/** One gate run that sorted findings with the baseline: how many were old, new and drift, in the filter's zone. */
export interface GateRow {
  repo: string;
  time: string;
  stage: string;
  branch: string | null;
  old: number;
  new: number;
  drift: number;
}

/** The kept runs whose baseline was used, newest first, with their old, new and drift counts summed over the checks in the filter's zone. */
export function gateRows(data: Pick<ReportData, "repos">, filter: ReportFilter): GateRow[] {
  const rows: GateRow[] = [];
  for (const repo of data.repos)
    for (const run of repo.runs) {
      if (run.baseline === null || run.baseline.counts.length === 0) continue;
      if (!keeps({ ...filter, zone: null }, repo.key, { ...run, check: null })) continue;
      const counted = run.baseline.counts.filter((count) => filter.zone === null || zoneOfCheck(count.check) === filter.zone);
      rows.push({
        repo: repo.key,
        time: run.time,
        stage: run.stage,
        branch: run.branch,
        old: counted.reduce((sum, count) => sum + count.old, 0),
        new: counted.reduce((sum, count) => sum + count.new, 0),
        drift: counted.reduce((sum, count) => sum + count.drift, 0),
      });
    }
  return rows.toSorted((left, right) => right.time.localeCompare(left.time));
}

/** One point of the baseline trend: a commit that changed the baseline, and how many entries it held in the picked set; null when it held no valid baseline. */
export interface TrendPoint {
  commit: string;
  date: string;
  entries: number | null;
}

/**
 * The baseline's entries at each commit that changed it, in the period and
 * zone of the filter: in total, or for one zone or one check (`pick`).
 */
export function trendPoints(data: Pick<ReportData, "baseline">, filter: ReportFilter, pick: string | null): TrendPoint[] {
  if (data.baseline.state !== "history") return [];
  const counted = (check: string) =>
    (filter.zone === null || zoneOfCheck(check) === filter.zone) && (pick === null || check === pick || zoneOfCheck(check) === pick);
  return data.baseline.points
    .filter((point) => (filter.from === null || point.date.slice(0, 10) >= filter.from) && (filter.to === null || point.date.slice(0, 10) <= filter.to))
    .map((point) => ({
      commit: point.commit,
      date: point.date,
      entries:
        point.state === "valid"
          ? Object.entries(point.checks)
              .filter(([check]) => counted(check))
              .reduce((sum, [, held]) => sum + held.entries, 0)
          : null,
    }));
}

/** The functions the report's page carries, in its own script, to count under its filters. */
export const REPORT_COUNTING = [counts, noFilter, notKnown, zoneOfCheck, keeps, overruledShare, checkRows, silentChecks, mostOverruled, gateRows, trendPoints] as const;
