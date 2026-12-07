/** One file that differs from the base commit. */
export interface ChangedFile {
  path: string;
  kind: "added" | "modified" | "deleted";
  added: number;
  deleted: number;
}

/** One line a diff added or removed. */
export interface DiffLine {
  path: string;
  line: number;
  text: string;
}

/**
 * The repository as the turn-end checks see it: the working tree, and the
 * commit where the branch left the default branch. Paths are relative to the
 * folder holding `.zita/`, the base of the role map. Checks read through this
 * and nothing else, so a test can hand them two small file maps instead of a
 * git checkout.
 */
export interface Repo {
  /** Every file in the working tree that git does not ignore. */
  readonly files: readonly string[];
  /** Every file that existed at the base commit. */
  readonly filesAtBase: readonly string[];
  readonly changedFiles: readonly ChangedFile[];
  readonly addedLines: readonly DiffLine[];
  readonly removedLines: readonly DiffLine[];
  read(path: string): string | null;
  readAtBase(path: string): string | null;
}

const EMPTY: ReadonlySet<number> = new Set();

/** The added lines of each change, by file: a change never changes, and its entry goes with it. */
const grouped = new WeakMap<Repo, ReadonlyMap<string, ReadonlySet<number>>>();

/**
 * The line numbers the change added in `path`. Read against the empty tree,
 * every line of the repo is added: the lines are grouped by file once per
 * change, so asking for one file's lines does not go through every line of
 * the repo.
 */
export function addedLinesIn(repo: Repo, path: string): ReadonlySet<number> {
  let byPath = grouped.get(repo);
  if (byPath === undefined) {
    const lines = new Map<string, Set<number>>();
    for (const { path: file, line } of repo.addedLines) {
      const known = lines.get(file);
      if (known === undefined) lines.set(file, new Set([line]));
      else known.add(line);
    }
    byPath = lines;
    grouped.set(repo, byPath);
  }
  return byPath.get(path) ?? EMPTY;
}
