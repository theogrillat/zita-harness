/**
 * The repo's stack, read from `.zita/stack.json`: what zita cannot guess
 * about a repo's projects (their language, their commands), keyed by the
 * role map's project names.
 *
 * `readStack` is the one reader. It never throws and never turns zita off:
 * a missing file gives no settings, an invalid one is named, and a bad entry
 * is flagged and ignored while the others hold.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { RoleMap } from "./roles.ts";

/** The stack file's name inside a repo's `.zita/`. */
export const STACK_FILE = "stack.json";

/** What to run to fill in a missing stack setting. */
export const STACK_STAGE = "run the stack stage of /zita align-harness";

// ---- projects.<p>.language (TECH-369) ----
/** The languages zita reads a project in. */
const LANGUAGES = ["typescript", "python"] as const;
export type Language = (typeof LANGUAGES)[number];
const LanguageSchema = z.enum(LANGUAGES, { error: () => `must be ${LANGUAGES.join(" or ")}` });
// ---- end projects.<p>.language ----

// ---- projects.<p>.tests (TECH-368) ----

/** A fresh folder per run, for the reports. A runner that writes LCOV into a folder writes `lcov.info` there. */
export const REPORTS_PLACEHOLDER = "{reports}";
/** Where a test command writes its JUnit XML results: `{reports}/junit.xml`. */
export const JUNIT_PLACEHOLDER = "{junit}";
/** Where it writes LCOV coverage: `{reports}/lcov.info`. */
export const LCOV_PLACEHOLDER = "{lcov}";
/** The changed files under the project's root that play a role, one argument each. */
export const CHANGED_PLACEHOLDER = "{changed}";

const PLACEHOLDERS = [REPORTS_PLACEHOLDER, JUNIT_PLACEHOLDER, LCOV_PLACEHOLDER, CHANGED_PLACEHOLDER];

/** A program and its arguments, run with no shell from the project's root. */
const Command = z
  .array(z.string().min(1))
  .min(1)
  .refine((args) => !PLACEHOLDERS.some((placeholder) => (args[0] ?? "").includes(placeholder)), { message: "the program, the first item, takes no placeholder" })
  .refine((args) => args.some((arg) => arg.includes(JUNIT_PLACEHOLDER) || arg.includes(REPORTS_PLACEHOLDER)), {
    message: `the command must write its JUnit XML report to ${JUNIT_PLACEHOLDER}, or junit.xml in ${REPORTS_PLACEHOLDER}`,
  })
  .refine((args) => args.every((arg) => arg === CHANGED_PLACEHOLDER || !arg.includes(CHANGED_PLACEHOLDER)), {
    message: `${CHANGED_PLACEHOLDER} must be a whole argument: it stands for several files`,
  });

const TestsSchema = z.strictObject({
  /** The full suite. It runs at push when there is no `related`. */
  command: Command.refine((args) => !args.includes(CHANGED_PLACEHOLDER), { message: `the full suite takes no ${CHANGED_PLACEHOLDER}: put that in related` }),
  /** The tests the changed files affect. With it, the tests run at turn end and push; without it, only the full suite, at push. */
  related: Command.refine((args) => args.includes(CHANGED_PLACEHOLDER), { message: `related must take the changed files, ${CHANGED_PLACEHOLDER}` }).optional(),
  /** The arguments that run the tests in a random order, added when TST-20 is applied and on TST-21's reruns. */
  shuffle: z
    .array(z.string().min(1))
    .min(1)
    .refine((args) => args.every((arg) => !PLACEHOLDERS.some((placeholder) => arg.includes(placeholder))), { message: "the shuffle arguments take no placeholder" })
    .optional(),
});

/** One project's test commands, as the repo writes them. */
export type ProjectTests = Readonly<z.infer<typeof TestsSchema>>;

// ---- end projects.<p>.tests ----

/** What one project of the role map says about itself. Other tickets add their keys here. */
export interface StackProject {
  language: Language | null;
  /** The project's test commands (TECH-368); null when not set or invalid. */
  tests: ProjectTests | null;
}

/** The repo's stack settings, and what was wrong with them. */
export interface Stack {
  file: string;
  /** `missing`, or why the file is invalid; with a problem, no setting holds. `null` when it was read. */
  problem: string | null;
  /** The settings per role-map project, by name. */
  projects: ReadonlyMap<string, StackProject>;
  /** Entries flagged and ignored, each with why. */
  flags: readonly string[];
}

const FileSchema = z.object({
  version: z.literal(1, { error: () => "must be 1" }),
  projects: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

/** Reads `<zitaDir>/stack.json` against the role map's projects. Never throws. */
export async function readStack(zitaDir: string, roles: RoleMap): Promise<Stack> {
  const file = join(zitaDir, STACK_FILE);
  const empty = (problem: string): Stack => ({ file, problem, projects: new Map(), flags: [] });
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return empty(code === "ENOENT" ? "missing" : `cannot be read (${code ?? String(error)})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return empty(`not valid JSON: ${(error as Error).message}`);
  }
  const parsed = FileSchema.safeParse(data);
  if (!parsed.success) return empty(parsed.error.issues.map((issue) => `${issue.path.join(".") || "file"}: ${issue.message}`).join("; "));
  const known = new Set(roles.projects.map((project) => project.name));
  const projects = new Map<string, StackProject>();
  const flags: string[] = [];
  for (const [name, entry] of Object.entries(parsed.data.projects ?? {})) {
    if (!known.has(name)) {
      flags.push(`projects.${name}: no project of that name in roles.json`);
      continue;
    }
    let language: Language | null = null;
    if (entry["language"] !== undefined) {
      const read = LanguageSchema.safeParse(entry["language"]);
      if (read.success) language = read.data;
      else flags.push(`projects.${name}.language: ${read.error.issues[0]?.message ?? "invalid"}`);
    }
    // projects.<p>.tests (TECH-368)
    let tests: ProjectTests | null = null;
    if (entry["tests"] !== undefined) {
      const read = TestsSchema.safeParse(entry["tests"]);
      if (read.success) tests = read.data;
      else flags.push(`projects.${name}.tests: ${read.error.issues.map((issue) => `${issue.path.join(".") || "tests"}: ${issue.message}`).join("; ")}`);
    }
    projects.set(name, { language, tests });
  }
  return { file, problem: null, projects, flags };
}

/** Which projects a language's tools read: every one (no stack file), the named ones, or none, with why. */
export type LanguageScope = { kind: "every project" } | { kind: "projects"; names: ReadonlySet<string> } | { kind: "off"; reason: string };

/**
 * The projects `stack` says are in `language`. With no stack file, every
 * project is read; with an invalid one, or none in `language`, none is, and
 * the reason says why.
 */
export function projectsIn(stack: Stack, language: Language): LanguageScope {
  if (stack.problem === "missing") return { kind: "every project" };
  if (stack.problem !== null) return { kind: "off", reason: `${STACK_FILE} is invalid: ${stack.problem}` };
  const names = new Set([...stack.projects].filter(([, project]) => project.language === language).map(([name]) => name));
  return names.size > 0
    ? { kind: "projects", names }
    : { kind: "off", reason: `not set in .zita/${STACK_FILE}: no project's language is ${language} (${STACK_STAGE})` };
}

// ---- what /zita status shows (TECH-368) ----

/** Why a check is off when its setting is missing: the tag `/zita status` shows, and the reason with how to set it. */
export const notSet = (key: string) => ({ tag: `not set in .zita/${STACK_FILE}: ${key}`, reason: `not set in .zita/${STACK_FILE}: ${key} (${STACK_STAGE})` });

/** No settings: what a repo with no `stack.json` has. */
export const emptyStack = (zitaDir: string): Stack => ({ file: join(zitaDir, STACK_FILE), problem: "missing", projects: new Map(), flags: [] });

/** Why the file is invalid, or null when it was read or is missing. */
const invalid = (stack: Stack): string | null =>
  stack.problem === null || stack.problem === "missing" ? null : `${stack.file} is invalid: ${stack.problem}. None of its settings apply.`;

/** The lines `/zita status` shows for the stack: each project's settings, then the flags. */
export function describeStack(stack: Stack): string[] {
  const problem = invalid(stack);
  if (stack.problem === "missing") return [`Stack: not set in .zita/ (no ${stack.file}). The checks that read it are off: ${STACK_STAGE}.`];
  if (problem !== null) return [problem];
  const lines = [`Stack from ${stack.file}:`];
  for (const [name, project] of stack.projects) {
    const tests = project.tests;
    const testsText =
      tests === null
        ? "no tests"
        : `tests ${tests.command.join(" ")}${tests.related === undefined ? " (the full suite, at push only)" : `; related ${tests.related.join(" ")} (at turn end and push)`}`;
    lines.push(`- ${name}: language ${project.language ?? "not set"}; ${testsText}`);
  }
  for (const flag of stack.flags) lines.push(`- ${flag}: ignored`);
  return lines;
}

/** Whether `/zita status` flags the file: invalid, or an entry refused. */
export const stackFlagged = (stack: Stack): boolean => invalid(stack) !== null || stack.flags.length > 0;

/** The one warning at session start when the file is invalid or an entry is refused, or `null`. */
export function stackWarning(stack: Stack): string | null {
  const problem = invalid(stack);
  if (problem !== null) return `zita: ${problem} /zita status shows the stack.`;
  if (stack.flags.length === 0) return null;
  return `zita: ${stack.file}: ${stack.flags.join("; ")}; ${stack.flags.length === 1 ? "that entry is" : "those entries are"} ignored. /zita status shows the stack.`;
}
// ---- end what /zita status shows ----
