import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { ChangedFile, DiffLine, Repo } from "./repo.ts";

/** 256 MiB: room for a large diff, which would overflow Node's 1 MiB default. */
const MAX_OUTPUT_BYTES = 268_435_456;
const CHANGE_KINDS = { A: "added", M: "modified", D: "deleted" } as const;

/** Runs git in `cwd` and returns what it printed, or null when it failed. */
function tryGit(cwd: string, args: readonly string[]): string | null {
  const run = spawnSync("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES });
  return run.status === 0 ? run.stdout : null;
}

function git(cwd: string, args: readonly string[]): string {
  const output = tryGit(cwd, args);
  if (output === null) throw new Error(`git ${args.join(" ")} failed`);
  return output;
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "");
}

/**
 * The repo's default branch, as the repo names it: the branch a remote's HEAD
 * points to (origin first), else `init.defaultBranch` when that branch exists.
 * Null when the repo names none.
 */
export function defaultBranch(gitRoot: string): string | null {
  const remotes = lines(tryGit(gitRoot, ["remote"]) ?? "").toSorted((a, b) => Number(b === "origin") - Number(a === "origin"));
  for (const remote of remotes) {
    const head = tryGit(gitRoot, ["symbolic-ref", "-q", "--short", `refs/remotes/${remote}/HEAD`])?.trim();
    if (head) return head;
  }
  const configured = tryGit(gitRoot, ["config", "init.defaultBranch"])?.trim();
  if (configured && tryGit(gitRoot, ["rev-parse", "-q", "--verify", `refs/heads/${configured}^{commit}`]) !== null) return configured;
  return null;
}

/** A branch HEAD's branch may have been made from: its name, the commit it points to, and whether it is the default branch. */
interface Candidate {
  name: string;
  tip: string;
  isDefault: boolean;
}

/** A candidate HEAD left: where it left it, and the commits from there to HEAD. */
interface Parent extends Candidate {
  mergeBase: string;
  distance: number;
}

/**
 * How many answers `byCommits` keeps; the oldest goes first past it. A turn
 * end asks two per local branch, and HEAD moves with each commit.
 */
const ANSWERS_LIMIT = 4096;

/**
 * What git answered about given commits, by repo and the commits' IDs. It
 * spares a turn end two git runs per local branch when HEAD and the branches
 * have not moved. A failure is not kept: the next turn end asks again.
 */
const answers = new Map<string, string>();

function byCommits(gitRoot: string, args: readonly string[]): string | null {
  const key = `${gitRoot}\0${args.join(" ")}`;
  const known = answers.get(key);
  if (known !== undefined) return known;
  const answer = tryGit(gitRoot, args)?.trim();
  if (!answer) return null;
  if (answers.size >= ANSWERS_LIMIT) {
    const oldest = answers.keys().next();
    if (oldest.done !== true) answers.delete(oldest.value);
  }
  answers.set(key, answer);
  return answer;
}

function mergeBase(gitRoot: string, head: string, tip: string): string | null {
  return byCommits(gitRoot, ["merge-base", head, tip]);
}

/** Where HEAD left `candidate`, and how far behind HEAD that is; null when they share no commit, the base is HEAD itself, or git cannot say. */
function parentAt(gitRoot: string, head: string, candidate: Candidate): Parent | null {
  const base = mergeBase(gitRoot, head, candidate.tip);
  if (base === null || base === head) return null;
  const count = byCommits(gitRoot, ["rev-list", "--count", `${base}..${head}`]);
  const distance = count === null ? Number.NaN : Number(count);
  return Number.isInteger(distance) && distance > 0 ? { ...candidate, mergeBase: base, distance } : null;
}

/** Closest to HEAD first; on a tie the default branch, then the branch name. */
function closer(a: Parent, b: Parent): number {
  return a.distance - b.distance || Number(b.isDefault) - Number(a.isDefault) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** The local branches but those named in `left`, with the commit each points to. */
function localBranchesBut(gitRoot: string, left: readonly (string | null)[]): Candidate[] {
  return lines(tryGit(gitRoot, ["for-each-ref", "--format=%(objectname)%00%(refname:short)", "refs/heads"]) ?? "").flatMap((line) => {
    const [tip = "", name = ""] = line.split("\0");
    return left.includes(name) ? [] : [{ name, tip, isDefault: false }];
  });
}

/**
 * The commit this work started from. On a branch, where HEAD left its nearest
 * parent: of the other local branches and the default branch, the one whose
 * merge base with HEAD is closest to HEAD (on a tie the default branch, then
 * the name); a branch at HEAD or ahead of it is no parent. So a branch stacked
 * on another is checked on its own commits. Else, and when HEAD is detached or
 * already on the default branch, where HEAD left the default branch. With no
 * default branch, HEAD; with no commit at all, the empty tree.
 */
export function baseCommit(gitRoot: string): string {
  const head = headCommit(gitRoot);
  if (head === null) return emptyTree(gitRoot);
  const branch = defaultBranch(gitRoot);
  const defaultTip = branch === null ? null : (tryGit(gitRoot, ["rev-parse", "-q", "--verify", `${branch}^{commit}`])?.trim() ?? null);
  const fromDefault = defaultTip === null ? null : mergeBase(gitRoot, head, defaultTip);
  const current = currentBranch(gitRoot);
  // Detached, or already on the default branch (HEAD is in it): as before stacks were read.
  if (current === null || fromDefault === head) return fromDefault ?? head;
  const candidates = [
    ...(branch === null || defaultTip === null ? [] : [{ name: branch, tip: defaultTip, isDefault: true }]),
    ...localBranchesBut(gitRoot, [current, branch]),
  ];
  const nearest = candidates.flatMap((candidate) => parentAt(gitRoot, head, candidate) ?? []).toSorted(closer)[0];
  return nearest?.mergeBase ?? fromDefault ?? head;
}

/** The empty tree: compared with it, every file of the working tree is new. */
export function emptyTree(gitRoot: string): string {
  return git(gitRoot, ["hash-object", "-t", "tree", "--stdin"]).trim();
}

/** The commit HEAD names, or null in a repo with no commit yet. */
export function headCommit(gitRoot: string): string | null {
  return tryGit(gitRoot, ["rev-parse", "-q", "--verify", "HEAD^{commit}"])?.trim() ?? null;
}

/** The branch HEAD is on, or null when HEAD is detached. */
export function currentBranch(gitRoot: string): string | null {
  return tryGit(gitRoot, ["symbolic-ref", "-q", "--short", "HEAD"])?.trim() || null;
}

/** A setting of git's config as it applies in the checkout, or null when it is not set or empty. */
export function gitConfig(gitRoot: string, key: string): string | null {
  return tryGit(gitRoot, ["config", "--get", key])?.trim() || null;
}

/** The git folder every worktree of the repo shares, as an absolute path; null when git cannot say. */
export function commonGitDir(gitRoot: string): string | null {
  const dir = tryGit(gitRoot, ["rev-parse", "--git-common-dir"])?.trim();
  return dir ? resolve(gitRoot, dir) : null;
}

/** The URL of the `origin` remote, or null when the repo has no such remote. */
export function originUrl(gitRoot: string): string | null {
  return tryGit(gitRoot, ["remote", "get-url", "origin"])?.trim() || null;
}

/**
 * The files under `base` whose working copy differs from HEAD, untracked ones
 * included, `.zita/` left out: as `git status --short` lists them.
 */
export function uncommittedFiles(base: string): string[] {
  return lines(git(base, ["status", "--porcelain", "--untracked-files=all", "--", ".", ":(exclude).zita"]));
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Reads a zero-context unified diff into the lines it adds and removes. */
function parseDiff(diff: string): { added: DiffLine[]; removed: DiffLine[] } {
  const result = { added: [] as DiffLine[], removed: [] as DiffLine[] };
  const cursor = { path: "", oldPath: "", oldLine: 0, newLine: 0, header: false };
  for (const text of diff.split("\n")) {
    // A file's header runs from `diff --git` to its first hunk; a removed `-- x` line is not one.
    if (text.startsWith("diff --git ")) {
      cursor.header = true;
      continue;
    }
    const hunk = HUNK_HEADER.exec(text);
    if (hunk) cursor.header = false;
    if (cursor.header) {
      if (text.startsWith("--- ")) cursor.oldPath = text.slice("--- a/".length);
      // A deleted file's new side is /dev/null: its lines belong to the old path.
      else if (text.startsWith("+++ ")) cursor.path = text === "+++ /dev/null" ? cursor.oldPath : text.slice("+++ b/".length);
    } else if (hunk) {
      cursor.oldLine = Number(hunk[1]);
      cursor.newLine = Number(hunk[2]);
    } else if (text.startsWith("+")) {
      result.added.push({ path: cursor.path, line: cursor.newLine, text: text.slice(1) });
      cursor.newLine += 1;
    } else if (text.startsWith("-")) {
      result.removed.push({ path: cursor.path, line: cursor.oldLine, text: text.slice(1) });
      cursor.oldLine += 1;
    }
  }
  return result;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The working tree compared with the base commit (see `baseCommit`), seen
 * from `base`, the folder holding `.zita/`. Paths are relative to `base`;
 * files outside it and under `.zita/` are left out. `commit` replaces that
 * base: the empty tree makes every file new.
 */
export function gitRepo(gitRoot: string, base: string, commit: string = baseCommit(gitRoot)): Repo {
  const prefix = relative(gitRoot, base).split(sep).join("/");
  const toLocal = (path: string): string | null => {
    const local = prefix === "" ? path : path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : null;
    return local === null || local === ".zita" || local.startsWith(".zita/") ? null : local;
  };
  const local = (paths: readonly string[]) => paths.flatMap((path) => toLocal(path) ?? []);

  const kinds = new Map(
    lines(git(gitRoot, ["diff", "--name-status", "--no-renames", commit])).map((line) => {
      const [status = "", path = ""] = line.split("\t");
      return [path, status === "A" || status === "D" ? status : "M"] as const;
    }),
  );
  const tracked = lines(git(gitRoot, ["diff", "--numstat", "--no-renames", commit])).flatMap((line): ChangedFile[] => {
    const [added = "0", deleted = "0", path = ""] = line.split("\t");
    const at = toLocal(path);
    // Binary files report "-" for both counts.
    return at === null ? [] : [{ path: at, kind: CHANGE_KINDS[kinds.get(path) ?? "M"], added: Number(added) || 0, deleted: Number(deleted) || 0 }];
  });
  const read = (path: string): string | null => {
    const full = join(base, path);
    return isFile(full) ? readFileSync(full, "utf8") : null;
  };
  const untracked = local(lines(git(gitRoot, ["ls-files", "--others", "--exclude-standard"])));
  // Lines as git counts them: a final newline ends the last line, it does not start another.
  const untrackedLines = untracked.map((path) => {
    const content = read(path) ?? "";
    return content === "" ? [] : content.replace(/\n$/, "").split("\n");
  });
  const diff = parseDiff(git(gitRoot, ["diff", "--unified=0", "--no-renames", "--no-color", "--no-ext-diff", commit]));
  const inScope = (diffLine: DiffLine): DiffLine[] => {
    const at = toLocal(diffLine.path);
    return at === null ? [] : [{ ...diffLine, path: at }];
  };
  const atBase = new Map<string, string | null>();

  return {
    files: local(lines(git(gitRoot, ["ls-files", "--cached", "--others", "--exclude-standard"]))).filter((path) => isFile(join(base, path))),
    filesAtBase: local(lines(git(gitRoot, ["ls-tree", "-r", "--name-only", "--full-tree", commit]))),
    changedFiles: [...tracked, ...untracked.map((path, index) => ({ path, kind: "added" as const, added: untrackedLines[index]!.length, deleted: 0 }))],
    addedLines: [
      ...diff.added.flatMap(inScope),
      ...untracked.flatMap((path, index) => untrackedLines[index]!.map((text, at) => ({ path, line: at + 1, text }))),
    ],
    removedLines: diff.removed.flatMap(inScope),
    read,
    readAtBase: (path) => {
      if (!atBase.has(path)) atBase.set(path, tryGit(gitRoot, ["show", `${commit}:${prefix === "" ? path : `${prefix}/${path}`}`]));
      return atBase.get(path) ?? null;
    },
  };
}
