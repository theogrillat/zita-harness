import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/** Name of the directory a repo commits to opt in to zita. */
export const ZITA_DIR = ".zita";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** The ancestors of `start`, nearest first, ending at the filesystem root. */
function ancestors(start: string): string[] {
  const dirs: string[] = [];
  let dir = resolve(start);
  for (;;) {
    dirs.push(dir);
    const parent = dirname(dir);
    if (parent === dir) return dirs;
    dir = parent;
  }
}

/** The nearest directory at or above `cwd` holding `.git` (a file or a directory), or `null`. */
export async function findGitRoot(cwd: string): Promise<string | null> {
  for (const dir of ancestors(cwd)) {
    if (await exists(join(dir, ".git"))) return dir;
  }
  return null;
}

/** The nearest `.zita/` directory from `cwd` up to and including `gitRoot`, or `null`. */
export async function findZitaDir(cwd: string, gitRoot: string): Promise<string | null> {
  for (const dir of ancestors(cwd)) {
    const candidate = join(dir, ZITA_DIR);
    if (await isDirectory(candidate)) return candidate;
    if (dir === gitRoot) return null;
  }
  return null;
}
