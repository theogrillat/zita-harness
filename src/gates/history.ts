/**
 * What git remembers from before the change, for the history gates. They read
 * through `History` and nothing else, so a test can hand them a few commits
 * instead of a repository. The history gates only report: none blocks.
 */
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { relative, sep } from "node:path";
import type { Code } from "../code-scans/code.ts";
import type { Found, TurnEndCheck } from "../turn-end/findings.ts";
import type { Layout } from "../turn-end/layout.ts";
import { isSourceFile } from "../turn-end/report.ts";
import { baseCommit } from "../turn-end/git-repo.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Toolbox } from "../turn-end/toolbox.ts";
import type { Role } from "../roles.ts";
import type { Thresholds } from "../thresholds.ts";
import { PUSH, workingCode } from "./common.ts";

/** One commit made before this change, and the files it touched, relative to the folder holding `.zita/`. */
export interface Commit {
  time: Date;
  files: readonly string[];
}

export interface History {
  /** The commits the base commit is built on, newest first. */
  readonly commits: readonly Commit[];
  /** The moment the history was read. Ages are measured against it. */
  readonly now: Date;
  /** When each line of a file was last written, as of the base commit. Line 1 comes first. */
  lineTimes(path: string): readonly Date[];
}

const MS_PER_DAY = 86_400_000;
const MS_PER_SECOND = 1000;
const COMMIT_MARK = "\u0001";
const MAX_OUTPUT_BYTES = 268_435_456;

/** Whole days between a moment in the past and the moment the history was read. */
export function daysAgo(history: History, time: Date): number {
  return Math.floor((history.now.getTime() - time.getTime()) / MS_PER_DAY);
}

/** The commits that touched a file. */
export function commitsTouching(history: History, path: string): Commit[] {
  return history.commits.filter((commit) => commit.files.includes(path));
}

/** Shared code that runs in production: a source file, in any language, that plays core or platform, not a test. */
export function isSharedProductionCode(layout: Layout, path: string): boolean {
  return isSourceFile(path) && !layout.plays(path, "test") && (layout.plays(path, "core") || layout.plays(path, "platform"));
}

function tryGit(cwd: string, args: readonly string[]): string | null {
  const run = spawnSync("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES });
  return run.status === 0 ? run.stdout : null;
}

/**
 * The history the change is built on: the commits up to where the branch
 * left the default branch, and blame at that commit. Paths are read relative
 * to `base`, the folder holding `.zita/`; files outside it are left out.
 * At most `maxCommits` are read: enough to see what changes together,
 * without reading years of history on each push.
 */
export function gitHistory(gitRoot: string, base: string, maxCommits: number): History {
  const commit = baseCommit(gitRoot);
  const prefix = relative(realpathSync(gitRoot), realpathSync(base)).split(sep).join("/");
  const toLocal = (path: string): string | null => (prefix === "" ? path : path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : null);
  const log = tryGit(gitRoot, ["log", commit, `--max-count=${String(maxCommits)}`, "--no-merges", "--no-renames", "--name-only", `--format=${COMMIT_MARK}%cI`]) ?? "";
  const commits = log
    .split(COMMIT_MARK)
    .filter((entry) => entry.trim() !== "")
    .map((entry) => {
      const [time = "", ...files] = entry.split("\n").filter((line) => line !== "");
      return { time: new Date(time), files: files.flatMap((file) => toLocal(file) ?? []) };
    });
  return {
    commits,
    now: new Date(),
    // A file that did not exist at the base commit has no lines to date.
    lineTimes: (path) =>
      (tryGit(gitRoot, ["blame", "--line-porcelain", commit, "--", prefix === "" ? path : `${prefix}/${path}`]) ?? "")
        .split("\n")
        .filter((line) => line.startsWith("committer-time "))
        .map((line) => new Date(Number(line.slice("committer-time ".length)) * MS_PER_SECOND)),
  };
}

/** A gate that reads the past as well as the change. It only reports. */
export interface HistoryGate {
  id: string;
  roles: readonly Role[];
  /** `limits` holds the numbers it judges by: it keeps none of its own. */
  run(history: History, code: Code, repo: Repo, limits: Thresholds): Found[];
}

function historyOf(tools: Toolbox): Promise<History> {
  return tools.once("gates:history", () => Promise.resolve(gitHistory(tools.gitRoot, tools.base, tools.thresholds["history-commits-max"])));
}

/** A history gate as a push check: git's history and the parsed working tree, each read once per run. */
export function historyCheck(gate: HistoryGate): TurnEndCheck {
  return {
    id: gate.id,
    roles: gate.roles,
    stages: PUSH,
    async run(repo, _layout, tools) {
      const [history, code] = await Promise.all([historyOf(tools), workingCode(repo, tools)]);
      return gate.run(history, code, repo, tools.thresholds).map((found) => ({ ...found, blocking: false }));
    },
  };
}
