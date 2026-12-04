/**
 * The report's data: one object, with a `version`, that the report's page
 * reads and nothing else. `zita report --json` prints it.
 *
 * It holds, from zita's folder on the machine, the findings log of every repo
 * zita was used on here, as the log has them (old lines included, with the
 * fields they lack as unknown); zita's check list, so the page can list the
 * checks that never fired; and, for the repo the report is made in, the
 * history of its `.zita/baseline.json` in git, one point per commit that
 * changed it. What does not depend on the page's filters is worked out here:
 * each line's day, check and developer as the filters read them, each
 * finding's ID, and each point's entries per check. The counts under a
 * filter are the shared ones (`findings-counts.ts`), which the page carries.
 *
 * It reads; it never writes a log, the baseline or anything in a repo.
 */
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { BASELINE_FILE, parseBaselineText } from "../baseline.ts";
import { CHECKS } from "../checks.ts";
import { checkRows, neverFired, noFilter, type CheckRow } from "../findings-counts.ts";
import { readLog, type LogRecord, type LoggedFinding } from "../findings-log.ts";
import { repoKey, zitaHome } from "../home.ts";
import { findGitRoot, findZitaDir } from "../locate.ts";
import { findingId, subjectKey } from "../turn-end/findings.ts";
import { FINDINGS_LOG } from "../turn-end/log.ts";
import { ZONES, zoneOf } from "../zones.ts";

/** The version of the report's data. The page reads only the version it was made for. */
export const REPORT_VERSION = 1;

/** The file in zita's folder for a repo that names the repo. */
export const REPO_FILE = "repo.json";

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

/** One repo's findings log. */
export interface ReportRepo {
  /** The name of zita's folder for it: unique on the machine. */
  key: string;
  /** The name its `repo.json` gives, else the folder's. */
  name: string;
  remote: string | null;
  /** Lines of its log that could not be read and were left out. */
  unreadable: number;
  runs: ReportRun[];
  findings: ReportFinding[];
  decisions: ReportDecision[];
  settlements: ReportSettlement[];
}

/** One commit that changed the baseline, with how many entries and findings it held per check. */
export type BaselinePoint = { commit: string; date: string; message: string } & (
  | { state: "valid"; checks: Record<string, { entries: number; findings: number }> }
  /** The file at that commit was not a baseline. */
  | { state: "invalid"; problem: string }
  /** The commit removed the file. */
  | { state: "missing" }
);

/** The baseline's history in the repo the report was made in. */
export type BaselineTrend =
  | { state: "none"; reason: string }
  /** `file` is the baseline's path from the git root; `points`, oldest first. */
  | { state: "history"; file: string; points: BaselinePoint[] };

export interface ReportData {
  version: typeof REPORT_VERSION;
  generatedAt: string;
  /** The day the report starts at, `YYYY-MM-DD`, or null for everything. */
  since: string | null;
  /** The key of the repo it was made in, or null outside a git repo or when zita has no folder for it. */
  here: string | null;
  zones: { id: string; name: string }[];
  checks: { id: string; name: string; zone: string; skill: string }[];
  repos: ReportRepo[];
  baseline: BaselineTrend;
  /** With no filter: per check, and the checks that never fired. The page counts the same way under its filters. */
  totals: { checks: CheckRow[]; neverFired: string[] };
}

const RepoFileSchema = z.object({
  name: z.string().min(1).optional().catch(undefined),
  remote: z.string().nullable().optional().catch(undefined),
});

/** What `repo.json` in zita's folder for a repo says of it; nothing when it is missing or unreadable. */
async function readRepoFile(dir: string): Promise<{ name?: string | undefined; remote?: string | null | undefined }> {
  try {
    const parsed = RepoFileSchema.safeParse(JSON.parse(await readFile(join(dir, REPO_FILE), "utf8")));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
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
          id: record.subject === undefined ? null : findingId({ check: record.check, file: record.file ?? "", subjectHash: subjectKey(record.subject) }),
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

const exists = (path: string) => readFile(path).then(() => true, () => false);

/**
 * Every repo zita keeps a findings log for under `home`, and the one at
 * `here` even with none yet: its lines from `since` on (UTC).
 */
async function readRepos(home: string, here: string | null, since: string | null): Promise<ReportRepo[]> {
  const reposDir = join(home, "repos");
  const folders = await readdir(reposDir, { withFileTypes: true }).catch(() => []);
  const repos: ReportRepo[] = [];
  for (const folder of folders.filter((entry) => entry.isDirectory()).toSorted((left, right) => left.name.localeCompare(right.name))) {
    const dir = join(reposDir, folder.name);
    if (folder.name !== here && !(await exists(join(dir, FINDINGS_LOG)))) continue;
    const { records, unreadable } = await readLog(dir);
    const named = await readRepoFile(dir);
    repos.push({
      key: folder.name,
      name: named.name ?? folder.name,
      remote: named.remote ?? null,
      unreadable,
      ...reportRecords(records.filter((record) => since === null || record.time >= since)),
    });
  }
  return repos;
}

const git = promisify(execFile);
/** 256 MiB: room for a large baseline. */
const MAX_OUTPUT_BYTES = 268_435_456;

/** The baseline's history: one point per commit that changed the file, oldest first, from `since` on. */
export async function baselineHistory(gitRoot: string, file: string, since: string | null): Promise<BaselinePoint[]> {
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
    .filter((commit) => since === null || commit.date >= since)
    .toReversed();
  const points: BaselinePoint[] = [];
  for (const commit of commits) {
    const text = await git("git", ["show", `${commit.commit}:${path}`], options).then(
      (shown) => shown.stdout,
      () => null,
    );
    if (text === null) {
      points.push({ ...commit, state: "missing" });
      continue;
    }
    const read = parseBaselineText(text);
    if ("problem" in read) {
      points.push({ ...commit, state: "invalid", problem: read.problem });
      continue;
    }
    const checks: Record<string, { entries: number; findings: number }> = {};
    for (const [check, section] of Object.entries(read.baseline.checks))
      checks[check] = { entries: section.entries.length, findings: section.entries.reduce((sum, entry) => sum + entry.count, 0) };
    points.push({ ...commit, state: "valid", checks });
  }
  return points;
}

/** The baseline's history in the repo at `cwd`, or why there is none. */
async function baselineTrend(cwd: string, gitRoot: string | null, since: string | null): Promise<BaselineTrend> {
  if (gitRoot === null) return { state: "none", reason: `${cwd} is not inside a git repo.` };
  const zitaDir = await findZitaDir(cwd, gitRoot);
  const file = zitaDir === null ? null : join(zitaDir, BASELINE_FILE);
  if (file === null || !(await exists(file))) return { state: "none", reason: `${gitRoot} has no .zita/${BASELINE_FILE}.` };
  return { state: "history", file: relative(gitRoot, file).split(sep).join("/"), points: await baselineHistory(gitRoot, file, since) };
}

/** The report's data, as made in `cwd`, from `since` on. */
export async function buildReport(cwd: string, since: string | null, env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<ReportData> {
  const gitRoot = await findGitRoot(cwd);
  const here = gitRoot === null ? null : repoKey(gitRoot);
  const repos = await readRepos(zitaHome(env), here, since);
  const checks = CHECKS.map((check) => ({ id: check.id, name: check.name, zone: zoneOf(check.id) ?? "", skill: check.skill }));
  const rows = checkRows({ repos }, noFilter());
  return {
    version: REPORT_VERSION,
    generatedAt: now.toISOString(),
    since,
    here: repos.some((repo) => repo.key === here) ? here : null,
    zones: ZONES.map((zone) => ({ id: zone.id, name: zone.name })),
    checks,
    repos,
    baseline: await baselineTrend(cwd, gitRoot, since),
    totals: { checks: rows, neverFired: neverFired(checks, rows, noFilter()) },
  };
}
