/**
 * A throwaway copy of the working tree, for the gates that rewrite code or
 * run tools that write: delete a feature, rename private names, plant bugs,
 * rerun the tests. The copy lives in zita's folder for the checkout, never in
 * the repo, and is removed afterwards, so the working tree is never touched.
 */
import { spawnSync } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readlink, rm, symlink } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import type { Toolbox } from "../turn-end/toolbox.ts";

const INSTALLED = "node_modules";
/** 256 MiB: room for the list of a large tree's files. */
const MAX_OUTPUT_BYTES = 268_435_456;
/**
 * Under node_modules, the dot folders kept in the copy: `.bin` holds links to
 * the packages, `.bun` and `.pnpm` are the package stores the other links
 * point into, linked read only. Every other dot folder is a tool cache, which
 * the copy must not share.
 */
const KEPT_DOT_FOLDERS = new Set([".bin", ".bun", ".pnpm"]);

/** Where a gate works: the copy of the git root, and the copy of the folder holding `.zita/`. */
export interface ScratchTree {
  root: string;
  base: string;
}

/** The files of the working tree git does not ignore, relative to the git root. `.zita/` is left out. */
function treeFiles(gitRoot: string): string[] {
  const run = spawnSync("git", ["-c", "core.quotePath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: gitRoot,
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  if (run.status !== 0) throw new Error(`git ls-files failed: ${run.stderr.trim()}`);
  return [...new Set(run.stdout.split("\0").filter((path) => path !== ""))].filter(
    (path) => path !== ".zita" && !path.startsWith(".zita/") && !path.includes("/.zita/"),
  );
}

/**
 * Gives the copy one folder's installed packages, without copying them. A
 * link is copied as written, so a link to a workspace lands on the copy of
 * that workspace, which the gate may have changed. A real package folder is
 * linked to the original, read only. A scope folder (`@x`) is walked the same
 * way. Works for npm, pnpm and bun layouts.
 */
async function linkInstalled(from: string, to: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(from);
  } catch {
    return;
  }
  await mkdir(to, { recursive: true });
  for (const name of entries) {
    if (name.startsWith(".") && !KEPT_DOT_FOLDERS.has(name)) continue;
    const source = join(from, name);
    const target = join(to, name);
    const stat = await lstat(source);
    if (stat.isSymbolicLink()) await symlink(await readlink(source), target);
    else if (name.startsWith("@") && stat.isDirectory()) await linkInstalled(source, target);
    else await symlink(source, target);
  }
}

/** Copies the working tree, and links the installed packages of each folder that has them. */
async function copyTree(gitRoot: string, root: string): Promise<void> {
  const files = treeFiles(gitRoot);
  for (const path of files) {
    const source = join(gitRoot, path);
    let stat;
    try {
      stat = await lstat(source);
    } catch {
      continue; // listed by git but deleted in the working tree
    }
    if (!stat.isFile() && !stat.isSymbolicLink()) continue;
    await mkdir(dirname(join(root, path)), { recursive: true });
    if (stat.isSymbolicLink()) await symlink(await readlink(source), join(root, path));
    else await copyFile(source, join(root, path));
  }
  await linkPackages(gitRoot, root, files);
}

/**
 * Gives the copy at `root` the installed packages of the working tree at
 * `gitRoot`, without copying them: those of the root, and of each folder of
 * `files` (relative to the root) that holds a package manifest.
 */
export async function linkPackages(gitRoot: string, root: string, files: readonly string[]): Promise<void> {
  const folders = new Set(["", ...files.filter((path) => basename(path) === "package.json").map((path) => dirname(path)).map((dir) => (dir === "." ? "" : dir))]);
  for (const folder of folders) {
    const from = join(gitRoot, folder, INSTALLED);
    let stat;
    try {
      stat = await lstat(from);
    } catch {
      continue; // no packages installed in this folder
    }
    // A node_modules that is itself a link (a monorepo tool, or a test) is copied as the link.
    if (stat.isSymbolicLink()) await symlink(await readlink(from), join(root, folder, INSTALLED));
    else await linkInstalled(from, join(root, folder, INSTALLED));
  }
}

/**
 * Runs `use` on a fresh copy of the working tree in the run's scratch folder,
 * and removes the copy after, whatever `use` did.
 */
export async function withScratchTree<T>(tools: Toolbox, use: (tree: ScratchTree) => Promise<T>): Promise<T> {
  const root = realpathSync(await mkdtemp(join(tools.scratch, "tree-")));
  try {
    await copyTree(tools.gitRoot, root);
    const inside = relative(realpathSync(tools.gitRoot), realpathSync(tools.base));
    const base = inside === "" ? root : join(root, ...inside.split(sep));
    await mkdir(base, { recursive: true });
    return await use({ root, base });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
