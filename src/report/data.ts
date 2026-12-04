/**
 * The report's data: one object, with a `version`, that the report's page
 * reads and nothing else. `zita report --json` prints it.
 *
 * It holds, from zita's folder on the machine, the findings log of every repo
 * zita was used on here, as the log has them (old lines included, with the
 * fields they lack as unknown); zita's check list, so the page can list the
 * checks that ran and never fired, and those that never ran; and, for the repo
 * the report is made in, each check's status in its `.zita/checks.json` and
 * whether a baseline can measure it there, and the history of its
 * `.zita/baseline.json` in git: one point per commit that changed it, with
 * what changed per check, and the entries of the latest one per file. What
 * does not depend on the page's filters is worked out here: each line's day,
 * check and developer as the filters read them, each finding's ID, each
 * point's entries per check and what moved them. The counts under a filter
 * and the shapes of the charts are the shared ones (`findings-counts.ts`),
 * which the page carries.
 *
 * It reads; it never writes a log, the baseline or anything in a repo.
 */
import { execFile } from "node:child_process";
import { access, readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { BASELINE_FILE, entryKey, parseBaselineText, type Baseline } from "../baseline.ts";
import { CHANGE_ONLY, readDefinitions, recordableIds } from "../baseline-run.ts";
import { CHECKS } from "../checks.ts";
import { GATES } from "../gates/index.ts";
import { JUDGED_CHECKS } from "../judged/run.ts";
import { readManifest, type CheckStatus } from "../manifest.ts";
import { readRoleMap } from "../roles.ts";
import { loadCodeChecks } from "../turn-end/code-checks.ts";
import { checkRows, noFilter, silentChecks, type CheckRow } from "../findings-counts.ts";
import { REVIEWER_CORES } from "../reviewer-cores.ts";
import { readLog, type LogRecord, type LoggedFinding } from "../findings-log.ts";
import { repoKey, zitaHome } from "../home.ts";
import { findGitRoot, findZitaDir } from "../locate.ts";
import { findingId, identityOf } from "../turn-end/findings.ts";
import { FINDINGS_LOG } from "../turn-end/log.ts";
import { REPO_FILE } from "../turn-end/provenance.ts";
import { ZONES, zoneOf } from "../zones.ts";

/** The version of the report's data. The page reads only the version it was made for. */
export const REPORT_VERSION = 2;

/** Where a line comes from, as the filters read it. Null when the line does not say: an old line, or a detached HEAD for the branch. */
export interface Origin {
  branch: string | null;
  /** `name <email>`, or whichever of the two the line has. */
  developer: string | null;
}

export interface ReportRun extends Origin {
  time: string;
  stage: string;
  outcome: string | null;
  /** The size of the change: files and lines. */
  files: number | null;
  lines: number | null;
  /** The IDs whose check ran; null on a line that does not say. */
  ran: string[] | null;
  /** How many findings the run logged. */
  findings: number | null;
  commit: string | null;
  /** What the baseline did: its state (`used`, `missing`, `invalid`, `conflicted`), and per check how many findings were old, new and drift. Null on a line that does not say. */
  baseline: { state: string; counts: { check: string; old: number; new: number; drift: number }[] } | null;
}

export interface ReportFinding extends Origin {
  time: string;
  stage: string;
  check: string;
  file: string | null;
  line: number | null;
  message: string | null;
  /** The flagged code, or what the finding is about: a measure, or the names it gives. */
  code: string | null;
  source: string | null;
  by: string | null;
  blocking: boolean | null;
  /** The finding's ID, from its identity (check, file and subject), as the gates show it. Null on a line with no subject. */
  id: string | null;
}

export interface ReportDecision extends Origin {
  time: string;
  stage: string;
  check: string | null;
  decision: "accept" | "reject" | "dispute";
  reason: string;
  title: string | null;
  file: string | null;
  line: number | null;
  source: string | null;
  by: string | null;
  blocking: boolean | null;
}

export interface ReportSettlement extends Origin {
  time: string;
  check: string;
  state: "waived" | "upheld";
  settledBy: string | null;
  reason: string | null;
  title: string | null;
  file: string | null;
  /** The dispute's ID. */
  id: string | null;
}

/**
 * One repo's findings logs. zita keeps a folder per checkout, so a repo used
 * from several worktrees has several folders: they are one repo when their
 * `repo.json` (else their latest line that says it) gives the same remote
 * URL, or, with no URL, the same name. A folder that names no repo is a repo
 * of its own, by the folder's name.
 */
export interface ReportRepo {
  /** What makes it one repo: `url:<url>`, `name:<name>` or `folder:<folder>`. Unique in the report. */
  key: string;
  /** The repo's name, else the folder's. */
  name: string;
  /** The URL of its `origin` remote, or null. */
  url: string | null;
  /** zita's folders it was read from, one per checkout. */
  folders: string[];
  /** Lines of its logs that could not be read and were left out. */
  unreadable: number;
  runs: ReportRun[];
  findings: ReportFinding[];
  decisions: ReportDecision[];
  settlements: ReportSettlement[];
}

/**
 * What happened to one check's section at a commit, against the commit before:
 * - `first`: the check was recorded for the first time (or again after its section was removed);
 * - `re-recorded`: recorded again, at another commit or with another definition;
 * - `same`: the same recording, with entries removed (fixed and shrunk) and added (by hand, `withReason` of them with a reason).
 * The distance moves only with `same`; the other two are measuring, not getting worse.
 */
export type SectionChange = { kind: "first" } | { kind: "re-recorded" } | { kind: "same"; removed: number; added: number; withReason: number };

/** What one commit's baseline held for a check: its entries and findings, the commit and the definition it was recorded with, and what changed. */
export interface HeldCheck {
  entries: number;
  findings: number;
  /** The commit the check was recorded at; null in a repo with no commit then. */
  recordedAt: string | null;
  /** The fingerprint of the check's definition when it was recorded. */
  fingerprint: string;
  change: SectionChange;
}

/** One commit that changed the baseline, with what it held per check, and what changed. */
export type BaselinePoint = { commit: string; date: string; message: string } & (
  /** `dropped`: the checks the commit before held that this one does not. */
  | { state: "valid"; checks: Record<string, HeldCheck>; dropped: string[] }
  /** The file at that commit was not a baseline. */
  | { state: "invalid"; problem: string }
  /** The commit removed the file. */
  | { state: "missing" }
);

/** The entries of the latest valid baseline per file and check: `counts` holds `[index in files, check, entries]`. A finding with no file has the file "". */
export interface LatestBaseline {
  commit: string;
  files: string[];
  counts: [number, string, number][];
}

/** The baseline's history in the repo the report was made in. */
export type BaselineTrend =
  | { state: "none"; reason: string }
  /** `file` is the baseline's path from the git root; `points`, oldest first; `latest`, the last valid commit's entries, whatever the period; null with none. */
  | { state: "history"; file: string; points: BaselinePoint[]; latest: LatestBaseline | null };

/**
 * Whether a baseline can measure a check in the repo the report was made in:
 * - `measurable`: zita's own recordable checks, and the IDs the repo has a rule, lint rule or type check for (as `zita baseline` records);
 * - `judged-only`: judged on each change only, so a baseline never holds it: reviewers, judged checks, push gates and change-only checks;
 * - `needs-rule`: none of zita's scans records it, but a rule or lint rule the repo writes for it would.
 * Null for a check that is not applied, or when the repo's `.zita/` was not read.
 */
export type Measure = "measurable" | "judged-only" | "needs-rule";

/** Whether the report read the `.zita/` of the repo it was made in, which says the checks' statuses and what a baseline can measure. */
export type ReportSetup = { state: "read" } | { state: "unread"; reason: string };

/** A check zita defines, with its status in the repo the report was made in. */
export interface ReportCheck {
  id: string;
  name: string;
  /** What the check protects, in one sentence. */
  protects: string;
  zone: string;
  skill: string;
  /** One of zita's reviewers judges it after each edit, which logs nothing when it finds nothing. */
  reviewed: boolean;
  /** Its status in `.zita/checks.json`; null with none, or when `.zita/` was not read. */
  status: CheckStatus | null;
  measure: Measure | null;
}

export interface ReportData {
  version: typeof REPORT_VERSION;
  generatedAt: string;
  /** The day the report starts at, `YYYY-MM-DD`, or null for everything. */
  since: string | null;
  /** The key of the repo it was made in, or null outside a git repo or when zita has no folder for its checkout. */
  here: string | null;
  zones: { id: string; name: string }[];
  checks: ReportCheck[];
  /** Whether the statuses and measures of `checks` were read. */
  setup: ReportSetup;
  repos: ReportRepo[];
  baseline: BaselineTrend;
  /** With no filter: per check, and the checks no line names, by whether they ran. The page counts the same way under its filters. */
  totals: { checks: CheckRow[] } & ReturnType<typeof silentChecks>;
}

/** A repo as `repo.json` and the log lines name it: its name, and the URL of its `origin` remote (null with none). */
interface NamedRepo {
  name: string;
  url: string | null;
}

const RepoFileSchema = z.object({ name: z.string().min(1), url: z.string().min(1).nullable().optional().catch(null) });

/** What `repo.json` in a folder of zita's names; null when it is missing or names no repo. */
async function readRepoFile(dir: string): Promise<NamedRepo | null> {
  try {
    const parsed = RepoFileSchema.safeParse(JSON.parse(await readFile(join(dir, REPO_FILE), "utf8")));
    return parsed.success ? { name: parsed.data.name, url: parsed.data.url ?? null } : null;
  } catch {
    return null;
  }
}

/** The repo the latest line that names one gives; null when none does. */
function repoOfLines(records: readonly LogRecord[]): NamedRepo | null {
  for (const record of records.toReversed()) {
    const name = record.repo?.name;
    if (typeof name === "string" && name !== "") return { name, url: record.repo?.url ?? null };
  }
  return null;
}

/** What makes folders one repo: the same URL; with none, the same name; with no name, the folder alone. */
export function repoIdentity(named: NamedRepo | null, folder: string): string {
  if (named === null) return `folder:${folder}`;
  return named.url === null ? `name:${named.name}` : `url:${named.url}`;
}

/** A developer as the filters name them: `name <email>`, or whichever the line has; null when it has neither. */
export function developerLabel(developer: { name?: string | null | undefined; email?: string | null | undefined } | undefined): string | null {
  const name = developer?.name ?? null;
  const email = developer?.email ?? null;
  if (name !== null && email !== null) return `${name} <${email}>`;
  return name ?? email;
}

const originOf = (record: LogRecord): Origin => ({ branch: record.branch ?? null, developer: developerLabel(record.developer) });

/** What a finding is about, for a person: its flagged code, its measure, or the names it gives. */
function codeOf(finding: LoggedFinding): string | null {
  const subject = finding.subject;
  if (subject === undefined) return finding.quote ?? null;
  switch (subject.kind) {
    case "code":
      return subject.text;
    case "measure":
      return `${subject.name} = ${String(subject.value)}`;
    case "named":
      return subject.names.join(", ");
  }
}

/** One repo's log lines, as the report holds them. */
export function reportRecords(records: readonly LogRecord[]): Pick<ReportRepo, "runs" | "findings" | "decisions" | "settlements"> {
  const lines: Pick<ReportRepo, "runs" | "findings" | "decisions" | "settlements"> = { runs: [], findings: [], decisions: [], settlements: [] };
  for (const record of records) {
    switch (record.type) {
      case "run":
        lines.runs.push({
          time: record.time,
          stage: record.stage,
          ...originOf(record),
          outcome: record.outcome ?? null,
          files: record.files ?? null,
          lines: record.lines ?? null,
          findings: record.findings ?? null,
          ran: record.ran ?? null,
          commit: record.commit ?? null,
          baseline: record.baseline === undefined ? null : { state: record.baseline.state, counts: record.baseline.counts ?? [] },
        });
        break;
      case "finding":
        lines.findings.push({
          time: record.time,
          stage: record.stage,
          ...originOf(record),
          check: record.check,
          file: record.file ?? null,
          line: record.line ?? null,
          message: record.message ?? null,
          code: codeOf(record),
          source: record.source ?? null,
          by: record.by ?? null,
          blocking: record.blocking ?? null,
          id: record.subject === undefined ? null : findingId(identityOf({ check: record.check, subject: record.subject, ...(record.file === undefined ? {} : { file: record.file }) })),
        });
        break;
      case "decision":
        lines.decisions.push({
          time: record.time,
          stage: record.stage,
          ...originOf(record),
          check: record.check,
          decision: record.decision,
          reason: record.reason,
          title: record.title ?? null,
          file: record.file ?? null,
          line: record.line ?? null,
          source: record.source ?? null,
          by: record.by ?? null,
          blocking: record.blocking ?? null,
        });
        break;
      case "settlement":
        lines.settlements.push({
          time: record.time,
          ...originOf(record),
          check: record.check,
          state: record.state,
          settledBy: record.settledBy ?? null,
          reason: record.reason ?? null,
          title: record.title ?? null,
          file: record.file ?? null,
          id: record.id ?? null,
        });
        break;
    }
  }
  return lines;
}

const exists = (path: string) => access(path).then(() => true, () => false);

/**
 * Every repo zita keeps a findings log for under `home`, its folders put
 * together, with the folder `here` (the checkout the report is made in) even
 * with no log yet: their lines from `since` on (UTC). Also the key of the
 * repo that folder belongs to, or null when zita has no folder for it.
 */
async function readRepos(home: string, here: string | null, since: string | null): Promise<{ repos: ReportRepo[]; hereKey: string | null }> {
  const reposDir = join(home, "repos");
  const folders = await readdir(reposDir, { withFileTypes: true }).catch(() => []);
  const repos = new Map<string, ReportRepo>();
  let hereKey: string | null = null;
  for (const folder of folders.filter((entry) => entry.isDirectory()).toSorted((left, right) => left.name.localeCompare(right.name))) {
    const dir = join(reposDir, folder.name);
    if (folder.name !== here && !(await exists(join(dir, FINDINGS_LOG)))) continue;
    const { records, unreadable } = await readLog(dir);
    const named = (await readRepoFile(dir)) ?? repoOfLines(records);
    const key = repoIdentity(named, folder.name);
    if (folder.name === here) hereKey = key;
    const lines = reportRecords(records.filter((record) => since === null || record.time >= since));
    const known = repos.get(key);
    if (known === undefined) {
      repos.set(key, { key, name: named?.name ?? folder.name, url: named?.url ?? null, folders: [folder.name], unreadable, ...lines });
      continue;
    }
    known.folders.push(folder.name);
    known.unreadable += unreadable;
    known.runs.push(...lines.runs);
    known.findings.push(...lines.findings);
    known.decisions.push(...lines.decisions);
    known.settlements.push(...lines.settlements);
  }
  const byTime = (left: { time: string }, right: { time: string }) => left.time.localeCompare(right.time);
  for (const repo of repos.values()) for (const lines of [repo.runs, repo.findings, repo.decisions, repo.settlements]) lines.sort(byTime);
  return { repos: [...repos.values()].toSorted((left, right) => left.name.localeCompare(right.name) || left.key.localeCompare(right.key)), hereKey };
}

const git = promisify(execFile);
/** 256 MiB: room for a large baseline. */
const MAX_OUTPUT_BYTES = 268_435_456;

/** What happened to a check's section between two valid baselines (`before` null: the first commit). */
function sectionChange(before: Baseline | null, after: Baseline, check: string): SectionChange {
  const was = before?.checks[check];
  const now = after.checks[check];
  if (was === undefined || now === undefined) return { kind: "first" };
  if (was.commit !== now.commit || was.fingerprint !== now.fingerprint) return { kind: "re-recorded" };
  const old = new Set(was.entries.map(entryKey));
  const kept = new Set(now.entries.map(entryKey));
  const added = now.entries.filter((entry) => !old.has(entryKey(entry)));
  return { kind: "same", removed: [...old].filter((key) => !kept.has(key)).length, added: added.length, withReason: added.filter((entry) => entry.reason !== undefined).length };
}

/** A valid baseline's entries per file and check. */
function latestOf(commit: string, baseline: Baseline): LatestBaseline {
  const files: string[] = [];
  const index = new Map<string, number>();
  const counts: [number, string, number][] = [];
  for (const [check, section] of Object.entries(baseline.checks)) {
    const perFile = new Map<string, number>();
    for (const entry of section.entries) perFile.set(entry.file, (perFile.get(entry.file) ?? 0) + 1);
    for (const [file, entries] of perFile) {
      let at = index.get(file);
      if (at === undefined) {
        at = files.length;
        index.set(file, at);
        files.push(file);
      }
      counts.push([at, check, entries]);
    }
  }
  return { commit, files, counts };
}

/**
 * The baseline's history: one point per commit that changed the file, oldest
 * first, from `since` on, each check's change measured against the commit
 * before it (even before `since`); and the latest valid commit's entries per
 * file, whatever `since`.
 */
export async function baselineHistory(gitRoot: string, file: string, since: string | null): Promise<{ points: BaselinePoint[]; latest: LatestBaseline | null }> {
  const path = relative(gitRoot, file).split(sep).join("/");
  const options = { cwd: gitRoot, maxBuffer: MAX_OUTPUT_BYTES, encoding: "utf8" as const };
  const log = await git("git", ["-c", "core.quotePath=false", "log", "--format=%H%x1f%cI%x1f%s", "--", path], options);
  const commits = log.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [commit = "", date = "", message = ""] = line.split("\u001f");
      return { commit, date: new Date(date).toISOString(), message };
    })
    .toReversed();
  const points: BaselinePoint[] = [];
  let before: Baseline | null = null;
  let latest: LatestBaseline | null = null;
  for (const commit of commits) {
    const text = await git("git", ["show", `${commit.commit}:${path}`], options).then(
      (shown) => shown.stdout,
      () => null,
    );
    const read = text === null ? null : parseBaselineText(text);
    let point: BaselinePoint;
    if (read === null) point = { ...commit, state: "missing" };
    else if ("problem" in read) point = { ...commit, state: "invalid", problem: read.problem };
    else {
      const checks: Record<string, HeldCheck> = {};
      for (const [check, section] of Object.entries(read.baseline.checks))
        checks[check] = {
          entries: section.entries.length,
          findings: section.entries.reduce((sum, entry) => sum + entry.count, 0),
          recordedAt: section.commit,
          fingerprint: section.fingerprint,
          change: sectionChange(before, read.baseline, check),
        };
      const dropped = before === null ? [] : Object.keys(before.checks).filter((check) => read.baseline.checks[check] === undefined);
      point = { ...commit, state: "valid", checks, dropped };
      before = read.baseline;
      latest = latestOf(commit.commit, read.baseline);
    }
    if (since === null || commit.date >= since) points.push(point);
  }
  return { points, latest };
}

/** The baseline's history in the repo at `cwd`, or why there is none. */
async function baselineTrend(cwd: string, gitRoot: string | null, since: string | null): Promise<BaselineTrend> {
  if (gitRoot === null) return { state: "none", reason: `${cwd} is not inside a git repo.` };
  const zitaDir = await findZitaDir(cwd, gitRoot);
  const file = zitaDir === null ? null : join(zitaDir, BASELINE_FILE);
  if (file === null || !(await exists(file))) return { state: "none", reason: `${gitRoot} has no .zita/${BASELINE_FILE}.` };
  try {
    return { state: "history", file: relative(gitRoot, file).split(sep).join("/"), ...(await baselineHistory(gitRoot, file, since)) };
  } catch (error) {
    // Such as a repo with no commit yet: the report still shows the logs.
    return { state: "none", reason: `the history of .zita/${BASELINE_FILE} could not be read from git: ${error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error)}` };
  }
}

/** The checks a baseline never holds, because they judge only what a change touched (ADR decision 19). */
const JUDGED_ONLY: ReadonlySet<string> = new Set([
  ...REVIEWER_CORES.flatMap((core) => core.checks.map((covered) => covered.id)),
  ...JUDGED_CHECKS.map((check) => check.id),
  ...GATES.map((check) => check.id),
  ...CHANGE_ONLY,
]);

/** Each check's status and measure in the repo's `.zita/`, or why it was not read. It reads; it writes nothing. */
async function setupOf(cwd: string, gitRoot: string | null): Promise<{ setup: ReportSetup; status: (check: string) => CheckStatus | null; measure: (check: string) => Measure | null }> {
  const unread = (reason: string) => ({ setup: { state: "unread" as const, reason }, status: () => null, measure: () => null });
  if (gitRoot === null) return unread(`${cwd} is not inside a git repo.`);
  const zitaDir = await findZitaDir(cwd, gitRoot);
  if (zitaDir === null) return unread(`${gitRoot} has no .zita/ folder.`);
  try {
    const manifest = await readManifest(zitaDir);
    if (manifest.problem !== null) return unread(`.zita/checks.json gives no statuses: ${manifest.problem}`);
    const roles = await readRoleMap(zitaDir);
    const definitions = await readDefinitions(zitaDir);
    const recordable = new Set(recordableIds(manifest.applied, await loadCodeChecks(zitaDir, roles, manifest.applied, definitions.thresholds)));
    const statuses = new Map(manifest.rows.map((row) => [row.check.id, row.status]));
    return {
      setup: { state: "read" },
      status: (check) => statuses.get(check) ?? null,
      measure: (check) => (!manifest.applied.has(check) ? null : recordable.has(check) ? "measurable" : JUDGED_ONLY.has(check) ? "judged-only" : "needs-rule"),
    };
  } catch (error) {
    return unread(`.zita/ could not be read: ${error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error)}`);
  }
}

/** The report's data, as made in `cwd`, from `since` on. */
export async function buildReport(cwd: string, since: string | null, env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<ReportData> {
  const gitRoot = await findGitRoot(cwd);
  const here = gitRoot === null ? null : repoKey(gitRoot);
  const { repos, hereKey } = await readRepos(zitaHome(env), here, since);
  const reviewed = new Set(REVIEWER_CORES.flatMap((core) => core.checks.map((covered) => covered.id)));
  const { setup, status, measure } = await setupOf(cwd, gitRoot);
  const checks = CHECKS.map((check): ReportCheck => ({
    id: check.id,
    name: check.name,
    protects: check.protects,
    zone: zoneOf(check.id) ?? "",
    skill: check.skill,
    reviewed: reviewed.has(check.id),
    status: status(check.id),
    measure: measure(check.id),
  }));
  const rows = checkRows({ repos }, noFilter());
  return {
    version: REPORT_VERSION,
    generatedAt: now.toISOString(),
    since,
    here: hereKey,
    zones: ZONES.map((zone) => ({ id: zone.id, name: zone.name })),
    checks,
    setup,
    repos,
    baseline: await baselineTrend(cwd, gitRoot, since),
    totals: { checks: rows, ...silentChecks({ repos, checks }, rows, noFilter()) },
  };
}
