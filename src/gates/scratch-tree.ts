/**
 * A throwaway copy of the working tree, for the gates that rewrite code or
 * run tools that write: delete a feature, rename private names, plant bugs,
 * rerun the tests. The copy lives in zita's folder for the checkout, never in
 * the repo, and is removed afterwards, so the working tree is never touched.
 *
 * The copy holds the files git does not ignore, and the folders
 * `.zita/stack.json` says packages are installed in
 * (`projects.<p>.installed`), linked and not copied. zita looks for no
 * manifest and names no folder, package store or tool: how a folder is linked
 * is read from what it holds.
 */
import { spawnSync } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readlink, rm, symlink } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import type { RoleMap } from "../roles.ts";
import { installedFolders, type Stack } from "../stack.ts";
import type { Toolbox } from "../turn-end/toolbox.ts";

/** 256 MiB: room for the list of a large tree's files. */
const MAX_OUTPUT_BYTES = 268_435_456;
/** The permission bits that make a file a program. */
const EXECUTABLE = 0o111;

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

/** Makes the link `path`, written as `target`. A file the copy already holds there is kept. */
async function linkAs(target: string, path: string): Promise<void> {
  try {
    await symlink(target, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

/** Whether the folder `path` holds a link at its top. Not so for a file, or a folder that cannot be read. */
async function holdsLinks(path: string): Promise<boolean> {
  try {
    return (await readdir(path, { withFileTypes: true })).some((entry) => entry.isSymbolicLink());
  } catch {
    return false;
  }
}

/** Whether the folder `path` holds a program at its top: a file that can be run. */
async function holdsPrograms(path: string): Promise<boolean> {
  try {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isFile() && ((await lstat(join(path, entry.name))).mode & EXECUTABLE) !== 0) return true;
    }
  } catch {
    // Not a folder: it holds nothing.
  }
  return false;
}

/**
 * Puts `source` in the copy at `target`, without copying a file. A link is
 * copied as written, so a link to a package of the repo lands on the copy of
 * that package, which the gate may have changed. A folder that holds links is
 * made again entry by entry, the same way. Anything else is linked to the
 * original. `pointed` takes where each copied link points in the original.
 */
async function place(source: string, target: string, pointed: string[]): Promise<void> {
  const stat = await lstat(source);
  if (stat.isSymbolicLink()) {
    const written = await readlink(source);
    pointed.push(resolve(dirname(source), written));
    await linkAs(written, target);
  } else if (stat.isDirectory() && (await holdsLinks(source))) {
    await mkdir(target, { recursive: true });
    for (const name of await readdir(source)) await place(join(source, name), join(target, name), pointed);
  } else await linkAs(source, target);
}

/** An entry of an installed folder not placed yet, with where it would go in the copy. */
interface Waiting {
  source: string;
  target: string;
}

/**
 * Gives the copy one installed folder. Its entries are placed one by one
 * (`place`). An entry at its top whose name starts with a dot is left out,
 * since a tool keeps its cache there and the copy must not share it, unless
 * the entry holds links or programs, or a link points into it: then the
 * packages need it. Which entries a link points into is known only once every
 * installed folder is read, so those that hold neither are returned, waiting.
 */
async function linkFolder(from: string, to: string, pointed: string[]): Promise<Waiting[]> {
  await mkdir(to, { recursive: true });
  const waiting: Waiting[] = [];
  for (const name of await readdir(from)) {
    const source = join(from, name);
    const target = join(to, name);
    if (!name.startsWith(".")) await place(source, target, pointed);
    else if (!(await lstat(source)).isSymbolicLink() && ((await holdsLinks(source)) || (await holdsPrograms(source)))) await place(source, target, pointed);
    else waiting.push({ source, target });
  }
  return waiting;
}

/**
 * The folders the stack says packages are installed in, relative to the git
 * root; `base` is the folder holding `.zita/`. One that leaves the repo has no
 * place in a copy of it, and is left out.
 */
export function installedIn(gitRoot: string, base: string, stack: Stack, roles: RoleMap): string[] {
  const inside = relative(realpathSync(gitRoot), realpathSync(base));
  // While no project says where its packages are installed, nothing is linked: none is looked for by name.
  return (installedFolders(stack, roles) ?? [])
    .map((folder) => normalize(join(inside, folder)))
    .filter((folder) => folder !== "." && !isAbsolute(folder) && folder !== ".." && !folder.startsWith(`..${sep}`));
}

/**
 * Gives the copy at `root` the installed folders of the working tree at
 * `gitRoot`, without copying them: each of `folders`, relative to the root.
 * One that is not on this machine is skipped.
 */
export async function linkInstalled(gitRoot: string, root: string, folders: readonly string[]): Promise<void> {
  // Where the links of every folder point: a package of one folder is often a link into a store another holds.
  const pointed: string[] = [];
  const waiting: Waiting[] = [];
  for (const folder of folders) {
    const from = join(gitRoot, folder);
    let stat;
    try {
      stat = await lstat(from);
    } catch {
      continue; // nothing is installed there on this machine
    }
    await mkdir(dirname(join(root, folder)), { recursive: true });
    // An installed folder that is itself a link (a monorepo tool, or a test) is copied as the link.
    if (stat.isSymbolicLink()) await linkAs(await readlink(from), join(root, folder));
    else if (stat.isDirectory()) waiting.push(...(await linkFolder(from, join(root, folder), pointed)));
  }
  for (const { source, target } of waiting) {
    if (pointed.some((to) => to === source || to.startsWith(`${source}${sep}`))) await place(source, target, pointed);
  }
}

/** Copies the working tree, and links the folders `installed` names, relative to the git root. */
async function copyTree(gitRoot: string, root: string, installed: readonly string[]): Promise<void> {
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
  await linkInstalled(gitRoot, root, installed);
}

/**
 * Runs `use` on a fresh copy of the working tree in the run's scratch folder,
 * and removes the copy after, whatever `use` did. `gate` names the gate the
 * copy is for, in the run's steps.
 */
export async function withScratchTree<T>(tools: Toolbox, use: (tree: ScratchTree) => Promise<T>, gate = "a gate"): Promise<T> {
  const root = realpathSync(await mkdtemp(join(tools.scratch, "tree-")));
  try {
    await tools.progress.step(`a copy of the working tree for ${gate}`, () => copyTree(tools.gitRoot, root, installedIn(tools.gitRoot, tools.base, tools.stack, tools.roles)));
    const inside = relative(realpathSync(tools.gitRoot), realpathSync(tools.base));
    const base = inside === "" ? root : join(root, ...inside.split(sep));
    await mkdir(base, { recursive: true });
    return await use({ root, base });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
