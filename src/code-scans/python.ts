/**
 * Which code is Python, and which checks read it.
 *
 * A role-map project is Python when a Python project file (`pyproject.toml`,
 * `setup.py`, `setup.cfg` or `mypy.ini`) sits at its root or in a folder above
 * it, up to the folder holding `.zita/`: the same rule as for a
 * `tsconfig.json`. A `.py` file is read when such a file sits in its folder or
 * above, up to that same folder.
 */
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { RoleMap } from "../roles.ts";

/** The files that make a folder and the folders under it a Python project. */
export const PYTHON_MARKERS = ["pyproject.toml", "setup.py", "setup.cfg", "mypy.ini"];

/**
 * The checks that read Python through the code model. Every other code scan
 * and judged check is off in a Python project: "not read in Python yet".
 */
export const READ_IN_PYTHON: ReadonlySet<string> = new Set(["TST-14", "TST-13", "TST-11", "DES-22", "SIM-6"]);

/** Whether the code model reads `path` as Python source. */
export function isPythonSource(path: string): boolean {
  return path.endsWith(".py");
}

/** Whether a Python project file sits in `dir` or a folder above it, up to `base`. Both absolute. */
export function underPythonProject(base: string, dir: string): boolean {
  for (let at = resolve(dir); ; at = dirname(at)) {
    const path = relative(base, at);
    if (path.startsWith(`..${sep}`) || path === "..") return false;
    if (PYTHON_MARKERS.some((marker) => existsSync(join(at, marker)))) return true;
    if (path === "" || dirname(at) === at) return false;
  }
}

/** Where one code scan or judged check reads the role-map projects. */
export interface Reach {
  /** Why it reads no project at all, or null when it reads one. */
  off: "no TypeScript project" | "no TypeScript or Python project" | "not read in Python yet" | null;
  /** The projects it skips because they are neither TypeScript nor, for a check that reads it, Python. */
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
  if (projects > 0 && skipped === projects) {
    if (notReadInPython.length > 0) off = "not read in Python yet";
    else off = readsPython ? "no TypeScript or Python project" : "no TypeScript project";
  }
  return { off, notTypeScript: neither, notReadInPython };
}

/** Each group of projects a check skips, with why: `api: not read in Python yet`. */
export function skipNotes(reach: Reach): string[] {
  return [
    ...(reach.notTypeScript.length > 0 ? [`${reach.notTypeScript.join(", ")}: not TypeScript`] : []),
    ...(reach.notReadInPython.length > 0 ? [`${reach.notReadInPython.join(", ")}: not read in Python yet`] : []),
  ];
}

/** The role-map projects that are Python. A project can be TypeScript as well. */
export function pythonProjects(map: RoleMap): string[] {
  return map.projects.filter((project) => underPythonProject(map.base, resolve(map.base, project.root))).map((project) => project.name);
}
