/**
 * What zita knows of a type checker the repo runs as a command: how its
 * output reads, and how it says its version. Type checkers share no report
 * format, so each has one small reader, picked by `types.checker` in
 * `.zita/stack.json` (`type-command.ts` holds the list).
 */

/** One error a command checker reported, as it wrote it. */
export interface CheckerError {
  /** As the checker printed it: from the folder it ran in, or absolute. */
  file: string;
  /** 1-based; below 1 when the error has no line. */
  line: number;
  /** The checker's own name for the error, when it gives one. */
  code: string | null;
  message: string;
}

/** The reader of one command checker. */
export interface CheckerReader {
  /**
   * The errors in what the checker printed; none when it reported only what
   * is not an error. Null when nothing printed is a report of its: with a
   * failed command, the checker did not run as zita reads it.
   */
  read(printed: string): CheckerError[] | null;
  /** What the command must do for its output to be read: said when it failed and nothing of its report could be read. */
  needs: string;
  /** The arguments that make it print its version. */
  versionArgs: readonly string[];
  /** The version in what it then prints; null when it is not there. */
  version(printed: string): string | null;
}
