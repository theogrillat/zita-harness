/**
 * What the code scans take from `.zita/stack.json`: which role-map projects
 * are TypeScript or Python, and what each is read with.
 */
import type { CodeSettings } from "../config.ts";
import type { RoleMap } from "../roles.ts";
import { installedFolders, notTypeScript, projectsNamed, typedProjects, type Stack } from "../stack.ts";
import { type Reach, reachOf, withPython } from "./python.ts";
import { withTypeScript } from "./typescript.ts";

/**
 * The code settings with the stack's TypeScript and Python projects, and the
 * folders it says packages are installed in, when a project says. Without a
 * project in a language, no file is read in that language.
 */
export function withStack(settings: CodeSettings, stack: Stack, roles: RoleMap): CodeSettings {
  const installed = installedFolders(stack, roles);
  return { ...withPython(withTypeScript(settings, stack, roles), stack), ...(installed === null ? {} : { installed }) };
}

/** Where the stack lets the checks read: the projects it leaves unread as TypeScript, and the ones it says are Python. */
export interface Languages {
  projects: number;
  notTypeScript: readonly string[];
  python: readonly string[];
}

/** Which role-map projects the stack leaves unread as TypeScript, and which it says are Python. */
export function languagesOf(stack: Stack, roles: RoleMap): Languages {
  const typed = new Set(typedProjects(stack, roles).map((project) => project.name));
  const names = roles.projects.map((project) => project.name);
  return { projects: names.length, notTypeScript: names.filter((name) => !typed.has(name)), python: projectsNamed(stack, "python") };
}

/** Where check `id` reads among the projects. */
export function reachIn(id: string, languages: Languages): Reach {
  return reachOf(id, languages.projects, languages.notTypeScript, languages.python);
}

/**
 * Why a check that reads only TypeScript reads nothing here: the stack
 * settings to write, or that the projects are Python. Null when the stack
 * names a TypeScript project. `whenAllPython` is what is said when every
 * project is Python: a check that reads Python another way, as the type check
 * does, gives its own.
 */
export function typeScriptOff(stack: Stack, roles: RoleMap, whenAllPython = "not read in Python yet"): string | null {
  const languages = languagesOf(stack, roles);
  if (languages.notTypeScript.length < languages.projects) return null;
  if (languages.projects === 0) return "no project in roles.json";
  const unset = languages.notTypeScript.filter((project) => !languages.python.includes(project));
  return unset.length > 0 ? notTypeScript(stack, unset).tag : whenAllPython;
}
