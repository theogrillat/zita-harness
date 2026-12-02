/**
 * The reader for mypy, the first type checker zita reads besides TypeScript.
 *
 * Type checkers share no report format, so each has a small reader here,
 * picked by `types.checker` in `.zita/stack.json`. zita does not bring mypy,
 * look for it, or choose its settings: the repo's `types.command` runs it,
 * with the repo's own configuration. This module only knows how mypy writes
 * its errors with `-O json`, one JSON object per line, how it ends, and how
 * it says its version.
 *
 * mypy's exit status alone does not say whether it found an error. It exits
 * 0 with none and 1 with some, but with `-O json` it also exits 1 when it
 * printed only notes (seen on mypy 2.3.1). It exits 2 on an error that stops
 * it: a syntax error, which it reports like any other, or a wrong option,
 * which it does not report as JSON. So the lines decide what the errors are,
 * and the status only says whether those lines can be the whole report.
 */
import { z } from "zod";
import type { CheckerError, CheckerReader, CheckerRun } from "./checker-reader.ts";

/** One line of `mypy -O json`. A note (`severity: "note"`) explains the error above it, and is not one. */
const LineSchema = z.object({
  file: z.string().min(1),
  line: z.number().int(),
  message: z.string(),
  code: z.string().nullish(),
  severity: z.string(),
});

/** The severity of a line that is an error. */
const ERROR = "error";

/** The exit status of a run that found errors, or printed notes. */
const FOUND = 1;

/** One line mypy printed with `-O json`, or null for any other line, such as a plugin's warning. */
function readLine(line: string): z.infer<typeof LineSchema> | null {
  if (!line.startsWith("{")) return null;
  try {
    return LineSchema.safeParse(JSON.parse(line)).data ?? null;
  } catch {
    return null;
  }
}

/**
 * The errors a run of `mypy -O json` reported. Null when the run cannot be
 * read as a check: it was killed; it exited 1 and printed no line of its
 * report (its errors went out as text, without `-O json`); or it exited with
 * another failure status and reported no error (a wrong option, a crash).
 */
function readMypy({ status, stdout }: CheckerRun): CheckerError[] | null {
  const lines = stdout.split("\n").flatMap((line) => readLine(line) ?? []);
  // mypy gives an error about a whole file a line below 1.
  const errors = lines.filter((line) => line.severity === ERROR).map((line) => ({ file: line.file, line: line.line >= 1 ? line.line : null, code: line.code ?? null, message: line.message }));
  if (status === 0) return errors;
  if (status === null) return null;
  if (status === FOUND) return lines.length > 0 ? errors : null;
  return errors.length > 0 ? errors : null;
}

/** mypy: its report with `-O json`, and the version `mypy --version` prints. */
export const MYPY: CheckerReader = {
  read: readMypy,
  needs: "the command must make mypy print its errors as JSON (-O json)",
  versionArgs: ["--version"],
  version: (printed: string) => /^mypy (?<version>\S+)/mu.exec(printed)?.groups?.["version"] ?? null,
};
