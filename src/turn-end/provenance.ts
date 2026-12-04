/**
 * Where a line of the findings log comes from: the repo, the branch, the
 * commit and the developer's git identity. Read through git once per run,
 * never asked for, and kept on the machine only.
 *
 * zita's folder for a repo is named by a hash of its path, so the folder also
 * holds `repo.json`, which names the repo: written when zita first uses the
 * folder, and rewritten when what it names changes.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { baseCommit, commonGitDir, currentBranch, gitConfig, headCommit, originUrl } from "./git-repo.ts";

/** The file in zita's folder for a repo that names the repo. */
export const REPO_FILE = "repo.json";

/** The repo a line comes from: its main checkout's folder name, and the URL of its `origin` remote without credentials (null with no such remote). */
export interface LoggedRepo {
  name: string;
  url: string | null;
}

/** The git identity in effect in the checkout. Either part is null when git has none. */
export interface Developer {
  name: string | null;
  email: string | null;
}

/** Where a line of the findings log comes from. */
export interface Provenance {
  /** Null when HEAD is detached. */
  branch: string | null;
  /** HEAD; null in a repo with no commit. */
  commit: string | null;
  /** Where the branch left the default branch, as the gates compute it; null in a repo with no commit. */
  base: string | null;
  repo: LoggedRepo;
  developer: Developer;
}

/** A remote URL with no user or password: `https://token@host/x` reads `https://host/x`. A scp-like `git@host:x` has none to remove. */
export function withoutCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, "$1");
}

/**
 * The repo's name: the folder of its main checkout, the one holding the `.git`
 * folder every worktree shares, so each worktree of a repo gives the same
 * name. A shared git folder not named `.git` (a submodule's, a bare repo's)
 * says nothing of a checkout: the name is then this checkout's folder.
 */
function repoName(gitRoot: string): string {
  const common = commonGitDir(gitRoot);
  return common !== null && basename(common) === ".git" ? basename(dirname(common)) : basename(gitRoot);
}

/** The repo at `gitRoot`, as a log line names it. */
export function readRepo(gitRoot: string): LoggedRepo {
  const url = originUrl(gitRoot);
  return { name: repoName(gitRoot), url: url === null ? null : withoutCredentials(url) };
}

/** Where a line logged now in the checkout at `gitRoot` comes from. */
export function readProvenance(gitRoot: string): Provenance {
  const commit = headCommit(gitRoot);
  return {
    branch: currentBranch(gitRoot),
    commit,
    base: commit === null ? null : baseCommit(gitRoot),
    repo: readRepo(gitRoot),
    developer: { name: gitConfig(gitRoot, "user.name"), email: gitConfig(gitRoot, "user.email") },
  };
}

/** Writes `repo.json` in `stateDir`, zita's folder for the repo at `gitRoot`, unless it already says the same. */
export async function nameRepo(gitRoot: string, stateDir: string, repo: LoggedRepo = readRepo(gitRoot)): Promise<void> {
  const text = `${JSON.stringify({ ...repo, path: gitRoot }, null, 2)}\n`;
  const file = join(stateDir, REPO_FILE);
  if ((await readFile(file, "utf8").catch(() => null)) === text) return;
  await mkdir(stateDir, { recursive: true });
  // Through a temporary file renamed over it, so no reader sees it half written.
  const temporary = `${file}.${String(process.pid)}.${randomUUID()}`;
  await writeFile(temporary, text);
  await rename(temporary, file);
}

/** Reads where this run's log lines come from, once, and names the repo in zita's folder for it on the way. */
export async function logProvenance(gitRoot: string, stateDir: string): Promise<Provenance> {
  const provenance = readProvenance(gitRoot);
  await nameRepo(gitRoot, stateDir, provenance.repo);
  return provenance;
}
