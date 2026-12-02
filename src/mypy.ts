/**
 * The reader for mypy, the first type checker zita reads besides TypeScript.
 *
 * Type checkers share no report format, so each has a small reader here,
 * picked by `types.checker` in `.zita/stack.json`. zita does not bring mypy,
 * look for it, or choose its settings: the repo's `types.command` runs it,
 * with the repo's own configuration. This module only knows how mypy writes
 * its errors with `-O json`, one JSON object per line, and how it says its
 * version.
 *
 * mypy's exit status does not say whether it found an error: with `-O json`
 * it exits 1 when it printed only notes (seen on mypy 2.3.1), and 2 on a
 * syntax error it reports like any other. So the lines decide: an error is a
 * line whose severity is `error`, and a failed run with no line of mypy's at
 * all did not run.
 */
import { z } from "zod";
import type { CheckerError, CheckerReader } from "./checker-reader.ts";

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

/** One line mypy printed with `-O json`, or null for any other line, such as a plugin's warning. */
function readLine(line: string): z.infer<typeof LineSchema> | null {
  if (!line.startsWith("{")) return null;
  try {
    return LineSchema.safeParse(JSON.parse(line)).data ?? null;
  } catch {
    return null;
  }
}

/** The errors in what mypy printed with `-O json`; null when it printed no line of its report. */
function readMypy(printed: string): CheckerError[] | null {
  const lines = printed.split("\n").flatMap((line) => readLine(line) ?? []);
  if (lines.length === 0) return null;
  return lines.filter((line) => line.severity === ERROR).map((line) => ({ file: line.file, line: line.line, code: line.code ?? null, message: line.message }));
}

export const MYPY: CheckerReader = {
  read: readMypy,
  needs: "the command must make mypy print its errors as JSON (-O json)",
  versionArgs: ["--version"],
  version: (printed: string) => /^mypy (?<version>\S+)/mu.exec(printed)?.groups?.["version"] ?? null,
};
