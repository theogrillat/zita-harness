import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { TypedProject } from "./stack.ts";

/** The one file zita reads from a repo's `.zita/` directory. */
export const CONFIG_FILE = "zita.json";

const Names = z.array(z.string().min(1)).default([]);

/**
 * What the code scans need to know about the repo's libraries. zita names no
 * library: the repo does, here. A list left out turns off the part of a scan
 * that reads it.
 */
const CodeSchema = z.strictObject({
  /** The outside packages whose types the scans read, because the repo's own types flow through them. */
  typedPackages: Names,
  /** Functions whose call holds a piece of state, typed by its type argument or its first argument. */
  stateCalls: Names,
  /** Functions that only build a class name: a string inside their call is styling, not data. */
  classNameCalls: Names,
  /** Functions that start a pattern-matching chain, `m(value).with(pattern, handler)`: each `.with` or `.when` is a branch. */
  matchCalls: Names,
});

/**
 * The judge that settles open disputes at turn end. `model` is `current` (the
 * session's model) or a `provider/model` id, in place of zita's default, as
 * for a reviewer.
 */
const JudgeSchema = z.strictObject({
  model: z.string().refine((value) => value.trim().length > 0, { message: "must not be blank" }),
});

/** Strict schema for `.zita/zita.json`. Unknown keys are rejected. */
export const ConfigSchema = z.strictObject({
  version: z.literal(1),
  code: CodeSchema.optional(),
  judge: JudgeSchema.optional(),
  /**
   * The repo's own agent rules a zita session closes to the agent. Read
   * entry by entry in `closed-paths.ts`: an invalid entry is flagged and
   * ignored, and never turns zita off.
   */
  closed: z.unknown().optional(),
});

export type ZitaConfig = z.infer<typeof ConfigSchema>;

/** How the repo's Python is read, from `.zita/stack.json`: its Python projects, and the names of its test idioms. */
export interface PythonCode {
  projects: readonly string[];
  idioms: PythonIdioms;
}

/** The names a Python reader needs; a list the stack leaves out is empty. */
export type PythonIdioms = Readonly<Record<"testCalls" | "assertCalls" | "callAssertions" | "callRecords" | "raisesCalls", readonly string[]>>;

/**
 * The repo's library names for the code scans, every list present. `python`
 * and `typescript` come from `.zita/stack.json`: the projects it says are in
 * each language. Without one, no file is read in that language. `installed`
 * comes from it too: the folders it says packages are installed in, from the
 * folder holding `.zita/`, which the scans follow no import into. It is absent
 * while no project says, which is not an empty list: the scans then cannot
 * tell a package of the repo from an outside one.
 */
export type CodeSettings = Readonly<z.infer<typeof CodeSchema>> & {
  readonly python?: PythonCode;
  readonly typescript?: readonly TypedProject[];
  readonly installed?: readonly string[];
};

/** The code settings of a config, an absent list read as empty. */
export function codeSettings(config: ZitaConfig | null): CodeSettings {
  return config?.code ?? CodeSchema.parse({});
}

export type ConfigResult =
  | { ok: true; file: string; config: ZitaConfig }
  | { ok: false; file: string; problem: string };

/** Reads and validates `<zitaDir>/zita.json`. Never throws. */
export async function readConfig(zitaDir: string): Promise<ConfigResult> {
  const file = join(zitaDir, CONFIG_FILE);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ok: false, file, problem: code === "ENOENT" ? "missing" : `cannot be read (${code ?? String(error)})` };
  }

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { ok: false, file, problem: `not valid JSON: ${(error as Error).message}` };
  }

  const parsed = ConfigSchema.safeParse(data);
  if (!parsed.success) return { ok: false, file, problem: describeIssues(parsed.error) };
  return { ok: true, file, config: parsed.data };
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}
