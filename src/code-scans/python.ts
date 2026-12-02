/**
 * Which code is Python, and which checks read it.
 *
 * A role-map project is Python when `.zita/stack.json` says so
 * (`projects.<project>.language`). Nothing is guessed: without it, no project
 * is Python. A `.py` file is read when it plays a role in a Python project.
 */
import type { CodeSettings, PythonCode, PythonIdioms } from "../config.ts";
import { type CodeKey, notSet, notTypeScript, projectsNamed, type Stack } from "../stack.ts";
import type { Layout } from "../turn-end/layout.ts";

/**
 * The checks that read Python through the code model. Every other code scan
 * and judged check is off in a Python project: "not read in Python yet".
 */
export const READ_IN_PYTHON: ReadonlySet<string> = new Set(["TST-14", "TST-13", "TST-11", "DES-22", "SIM-6"]);

/** Whether the code model reads `path` as Python source. */
export function isPythonSource(path: string): boolean {
  return path.endsWith(".py");
}

/** Whether `path` is Python the code model reads: Python source that plays a role in a Python project. */
export function isJudgedPython(layout: Layout, python: PythonCode, path: string): boolean {
  const project = layout.placeOf(path).project;
  return isPythonSource(path) && layout.playsAnyRole(path) && project !== null && python.projects.includes(project);
}

/** Where one code scan or judged check reads the role-map projects. */
export interface Reach {
  /** Why it reads no project at all, or null when it reads one: the stack names no language it reads for any, or only Python, which it does not read yet. */
  off: "no project read" | "not read in Python yet" | null;
  /** The projects it skips because the stack says they are neither TypeScript nor, for a check that reads it, Python. */
  notTypeScript: string[];
  /** The Python projects that are not TypeScript, which it skips because it does not read Python yet. */
  notReadInPython: string[];
}

/**
 * Where check `id` reads, given the projects of `map`, the ones that are not
 * TypeScript, and the ones that are Python. With no project at all, it reads
 * the whole base.
 */
export function reachOf(id: string, projects: number, notTypeScript: readonly string[], python: readonly string[]): Reach {
  const readsPython = READ_IN_PYTHON.has(id);
  const pythonOnly = notTypeScript.filter((project) => python.includes(project));
  const neither = notTypeScript.filter((project) => !python.includes(project));
  const notReadInPython = readsPython ? [] : pythonOnly;
  const skipped = neither.length + notReadInPython.length;
  let off: Reach["off"] = null;
  if (projects > 0 && skipped === projects) off = notReadInPython.length > 0 ? "not read in Python yet" : "no project read";
  return { off, notTypeScript: neither, notReadInPython };
}

/** Why a check that reads no project is off, as `/zita status` says it: the stack settings to write, or that Python is not read yet. Null when it reads one. */
export function reachOff(reach: Reach, stack: Stack): string | null {
  return reach.off === "no project read" ? notTypeScript(stack, reach.notTypeScript).tag : reach.off;
}

/** Each group of projects a check skips, with why: the stack setting to write, or `api: not read in Python yet`. */
export function skipNotes(reach: Reach, stack: Stack): string[] {
  return [
    ...(reach.notTypeScript.length > 0 ? [`${reach.notTypeScript.join(", ")}: ${notTypeScript(stack, reach.notTypeScript).tag}`] : []),
    ...(reach.notReadInPython.length > 0 ? [`${reach.notReadInPython.join(", ")}: not read in Python yet`] : []),
  ];
}

/** The idiom lists a Python reader takes from the stack's `code`. */
export const IDIOMS: readonly CodeKey[] = ["testCalls", "assertCalls", "callAssertions", "callRecords", "raisesCalls"];

/** How the repo's Python is read, from its stack: undefined when no project is Python. */
export function pythonCodeOf(stack: Stack): PythonCode | undefined {
  const projects = projectsNamed(stack, "python");
  if (projects.length === 0) return undefined;
  const idioms = Object.fromEntries(IDIOMS.map((key) => [key, stack.code[key] ?? []])) as Record<CodeKey, readonly string[]>;
  return { projects, idioms: idioms satisfies PythonIdioms };
}

/** The code settings with the stack's Python, when it names any. */
export function withPython(settings: CodeSettings, stack: Stack): CodeSettings {
  const python = pythonCodeOf(stack);
  return python === undefined ? settings : { ...settings, python };
}

/** The role-map projects that are Python. */
export function pythonProjects(settings: CodeSettings): readonly string[] {
  return settings.python?.projects ?? [];
}

/**
 * What `/zita status` says about Python: the Python projects and the
 * idioms the stack leaves out, or why no project is read as Python.
 */
export function describePython(stack: Stack, projectNames: readonly string[], running: readonly string[]): string | null {
  const python = pythonCodeOf(stack);
  if (python === undefined) {
    const unset = projectNames.filter((name) => (stack.projects.get(name)?.language ?? null) === null);
    return unset.length === 0 ? null : `Python: no project is read as Python. ${notSet("projects.<project>.language").reason}, for ${unset.join(", ")}.`;
  }
  const notRead = running.filter((id) => !READ_IN_PYTHON.has(id));
  const missing = IDIOMS.filter((key) => stack.code[key] === undefined).map((key) => `code.${key}`);
  return [
    `Python (projects.<project>.language in .zita/stack.json): ${python.projects.join(", ")}. The checks that read Python are ${[...READ_IN_PYTHON].join(", ")}; these applied checks are not read in Python yet, so they skip its Python files: ${notRead.length > 0 ? notRead.join(", ") : "none"}.`,
    ...(missing.length > 0 ? [`The checks that read Python find nothing these name: ${notSet(missing.join(", ")).reason}.`] : []),
  ].join(" ");
}
