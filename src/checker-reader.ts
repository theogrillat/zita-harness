/**
 * What zita knows of a type checker the repo runs as a command: how its
 * report reads, and how it says its version. Type checkers share no report
 * format, so each has one small reader, picked by `types.checker` in
 * `.zita/stack.json` (`type-command.ts` holds the list).
 */

/** One error a command checker reported, as it wrote it. */
export interface CheckerError {
  /** As the checker printed it: from the folder it ran in, or absolute. */
  file: string;
  /** 1-based; null when the error is about the whole file. */
  line: number | null;
  /** The checker's own name for the error, when it gives one. */
  code: string | null;
  message: string;
}

/** How a checker's run ended: its exit status (null when it was killed) and what it printed. */
export interface CheckerRun {
  status: number | null;
  stdout: string;
}

/** The reader of one command checker. */
export interface CheckerReader {
  /**
   * The errors the run reported; none for a clean run. Null when the run did
   * not end as a check of this checker does: it failed, and what it printed
   * is not its report. A checker's exit status means what that checker says
   * it means, so the reader decides, not zita's engine.
   */
  read(run: CheckerRun): CheckerError[] | null;
  /** What the command must do for its report to be read: said when `read` gives null. */
  needs: string;
  /** The arguments that make it print its version. */
  versionArgs: readonly string[];
  /** The version in what it then prints; null when it is not there. */
  version(printed: string): string | null;
}
