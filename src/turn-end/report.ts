import { readFile } from "node:fs/promises";
import type { z } from "zod";

/** How much of a tool's output an error quotes. */
export const PREVIEW_LENGTH = 300;

/** What a program that failed printed, for the finding that says its check did not run: why it could not start, else its errors, else its output. */
export function printedBy(run: { error?: string; stderr: string; stdout: string }): string {
  return (run.error ?? (run.stderr.trim() || run.stdout)).trim().slice(0, PREVIEW_LENGTH) || "it printed nothing";
}

/**
 * Reads a tool's JSON report through the schema the check expects. A report
 * that does not parse, or has another shape, throws: the check then says it
 * did not run, a blocking finding, never a silent "no findings".
 */
export function readReport<Schema extends z.ZodType>(tool: string, text: string, schema: Schema): z.infer<Schema> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${tool} did not write the JSON report this check reads. It wrote: ${text.slice(0, PREVIEW_LENGTH) || "nothing"}`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined || issue.path.length === 0 ? "" : ` at ${issue.path.join(".")}`;
    throw new Error(`${tool}'s report does not have the shape this check reads${where}: ${issue?.message ?? "invalid"}`);
  }
  return parsed.data;
}

/** Reads a report a tool wrote to a file. A missing file means the tool crashed: `crashed` says what it printed. */
export async function readReportFile<Schema extends z.ZodType>(tool: string, file: string, schema: Schema, crashed: string): Promise<z.infer<Schema>> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new Error(`${tool} wrote no report: ${crashed.trim().slice(0, PREVIEW_LENGTH) || "it printed nothing"}`);
  }
  return readReport(tool, text, schema);
}

/**
 * Code files the scans read: JavaScript and TypeScript, type declarations left
 * out. No generated file is known by its name: the role map's `unread` list
 * says which files no check reads.
 */
export function isCodeFile(path: string): boolean {
  return /\.[cm]?[jt]sx?$/.test(path) && !/\.d\.[cm]?ts$/.test(path);
}

/**
 * Source files in any language zita reads without parsing: the code files,
 * and Python. Stubs (`.pyi`) are left out, like type declarations. The checks
 * that run the repo's JavaScript tests keep to `isCodeFile`.
 */
export function isSourceFile(path: string): boolean {
  return isCodeFile(path) || isPythonFile(path);
}

/** Python source, stubs (`.pyi`) left out. */
export function isPythonFile(path: string): boolean {
  return /\.py$/.test(path);
}
