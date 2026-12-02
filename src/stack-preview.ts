/**
 * What a stack does to a repo, shown before it is agreed: for each project of
 * the role map, its language, the compiler configs it is read with and how
 * many files each includes, its compiler, its test commands and whether their
 * programs are found; then the idiom names, the entries zita would ignore,
 * and what is not set.
 *
 * `zita stack <file>` prints it for a proposed stack or for
 * `.zita/stack.json`, and the `align-harness` skill shows it to the developer
 * before the stack is written.
 */
import { join } from "node:path";
import { IDIOMS } from "./code-scans/python.ts";
import { placeOf, type Project, type RoleMap } from "./roles.ts";
import { STACK_FILE, typedProjects, type Stack, type StackProject, type TypedProject } from "./stack.ts";
import { locateProgram } from "./turn-end/test-runner.ts";
import { isTypeScriptFile, TypeCheck, typeScriptFor } from "./type-check.ts";

/** Files no config includes, listed per project. */
const UNREAD_SHOWN = 5;

/** The preview's lines, and whether something in it must be fixed before the stack is written. */
export interface StackPreview {
  lines: string[];
  flagged: boolean;
}

const plural = (count: number, one: string, many = `${one}s`) => `${String(count)} ${count === 1 ? one : many}`;

/** A TypeScript project's lines: each config with the files it includes, the role-playing files none includes, and the compiler. */
function typedLines(project: Project, entry: StackProject, typed: TypedProject | undefined, types: TypeCheck, roles: RoleMap, files: readonly string[]): { lines: string[]; flagged: boolean; notSet: string[] } {
  const own = typeScriptFor(null).origin;
  if (typed === undefined || entry.typeConfig === null)
    return { lines: ["  typeConfig: not set: the type check and the code scans skip this project"], flagged: false, notSet: [`projects.${project.name}.typeConfig`] };
  const lines: string[] = [];
  let flagged = false;
  for (const [index, config] of typed.configs.entries()) {
    const files = types.filesIn(join(roles.base, config));
    if (files === null) flagged = true;
    lines.push(files === null ? `! typeConfig ${entry.typeConfig[index] ?? config}: ${config} cannot be read` : `  typeConfig ${entry.typeConfig[index] ?? config}: ${plural(files, "file")}`);
  }
  const unread = files.filter((file) => {
    const place = placeOf(roles, file);
    return place.project === project.name && place.roles.size > 0 && isTypeScriptFile(file) && types.projectsOf(join(roles.base, file)).length === 0;
  });
  if (unread.length > 0) {
    lines.push(`  ${plural(unread.length, "TypeScript file plays", "TypeScript files play")} a role and no typeConfig includes ${unread.length === 1 ? "it" : "them"}: the type check and the code scans skip ${unread.length === 1 ? "it" : "them"}.`);
    lines.push(...unread.slice(0, UNREAD_SHOWN).map((file) => `    e.g. ${file}`));
  }
  if (typed.compiler === null) lines.push(`  types.compiler: not set: zita's own TypeScript ${own.version} checks it`);
  else {
    const loaded = typeScriptFor(join(roles.base, typed.compiler)).origin;
    if (loaded.from === "zita") flagged = true;
    lines.push(
      loaded.from === "project"
        ? `  types.compiler ${entry.compiler ?? typed.compiler}: TypeScript ${loaded.version}`
        : `! types.compiler ${entry.compiler ?? typed.compiler}: ${typed.compiler} could not be loaded as a compiler package; zita's own TypeScript ${own.version} would check it`,
    );
  }
  return { lines, flagged, notSet: [] };
}

/** A project's test commands, each with where its program is, or that it is not found. */
async function testLines(base: string, project: Project, entry: StackProject, env: NodeJS.ProcessEnv): Promise<{ lines: string[]; notSet: string[] }> {
  const { tests } = entry;
  if (tests === null) return { lines: ["  tests: not set: zita runs no tests for this project"], notSet: [`projects.${project.name}.tests`] };
  const lines: string[] = [];
  for (const [label, args] of [["command", tests.command], ["related", tests.related]] as const) {
    if (args === undefined) {
      lines.push(`  tests.${label}: not set: the full suite runs, at push only`);
      continue;
    }
    const program = await locateProgram(base, { name: project.name, root: project.root, tests }, args, env);
    lines.push(`  tests.${label}: ${args.join(" ")} (${"path" in program ? `program at ${program.path}` : `program not found on this machine: ${args[0] ?? ""}`})`);
  }
  if (tests.shuffle !== undefined) lines.push(`  tests.shuffle: ${tests.shuffle.join(" ")}`);
  return { lines, notSet: [] };
}

/**
 * The preview of `stack`, read against the projects of `roles`, over `files`
 * (paths relative to the map's base). A stack with a problem sets nothing:
 * the preview says why and shows nothing else.
 */
export async function previewStack(stack: Stack, roles: RoleMap, files: readonly string[], env: NodeJS.ProcessEnv): Promise<StackPreview> {
  if (stack.problem === "missing") return { lines: [`${stack.file} does not exist.`], flagged: true };
  if (stack.problem !== null) return { lines: [`${stack.file} is invalid: ${stack.problem}`, "It sets nothing. Fix it and run this again."], flagged: true };

  const lines = [`Stack from ${stack.file}, read against the ${plural(roles.projects.length, "project")} of ${roles.file}. Paths under a project are from its root.`];
  if (roles.projects.length === 0) lines.push("! The role map names no project, so the stack has nothing to describe: map the roles first.");
  let flagged = roles.projects.length === 0 || stack.flags.length > 0;
  const notSet: string[] = [];
  const typed = typedProjects(stack, roles);
  const types = new TypeCheck(roles, typed);
  try {
    for (const project of roles.projects) {
      const entry = stack.projects.get(project.name) ?? { language: null, typeConfig: null, compiler: null, tests: null };
      lines.push("", `Project ${project.name} (${project.root}): language ${entry.language ?? "not set: no check that parses code reads this project"}`);
      if (entry.language === null) notSet.push(`projects.${project.name}.language`);
      if (entry.language === "typescript") {
        const own = typedLines(project, entry, typed.find((each) => each.name === project.name), types, roles, files);
        lines.push(...own.lines);
        notSet.push(...own.notSet);
        flagged ||= own.flagged;
      }
      const tests = await testLines(roles.base, project, entry, env);
      lines.push(...tests.lines);
      notSet.push(...tests.notSet);
    }
  } finally {
    types.dispose();
  }

  const python = roles.projects.filter((project) => stack.projects.get(project.name)?.language === "python").map((project) => project.name);
  const idioms = IDIOMS.filter((key) => stack.code[key] !== undefined);
  if (python.length > 0 || idioms.length > 0) {
    lines.push("", python.length > 0 ? `Code idioms, read in the Python projects (${python.join(", ")}):` : "Code idioms: no project is Python, so nothing reads them.");
    for (const key of IDIOMS) {
      const names = stack.code[key];
      if (names !== undefined) lines.push(`  code.${key}: ${names.join(", ")}`);
      else if (python.length > 0) {
        lines.push(`  code.${key}: not set: the checks that read Python find nothing it would name`);
        notSet.push(`code.${key}`);
      }
    }
  }

  if (stack.flags.length > 0) {
    lines.push("", `Ignored (${String(stack.flags.length)}): zita does not read these entries.`);
    for (const flag of stack.flags) lines.push(`! ${flag}`);
  }
  lines.push("", notSet.length === 0 ? "Nothing is left out." : `Not set (${String(notSet.length)}): ${notSet.join(", ")}. Each turns off the checks that read it; /zita status says which.`);
  lines.push(flagged ? `Fix the lines marked ! before writing .zita/${STACK_FILE}.` : `Nothing to fix: zita would read .zita/${STACK_FILE} as shown.`);
  return { lines, flagged };
}
