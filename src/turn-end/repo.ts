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
