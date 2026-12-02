/**
 * What a stack does to a repo, shown before it is agreed: for each project of
 * the role map, its language, the compiler configs it is read with and how
 * many files each includes, its compiler, its type command with the checker's
 * version, its test commands and whether their programs are found, its
 * manifests and the folders its packages are installed in; then the idiom
 * names, the lockfiles, the entries zita would ignore, and what is not set.
 *
 * `zita stack <file>` prints it for a proposed stack or for
 * `.zita/stack.json`, and the `align-harness` skill shows it to the developer
 * before the stack is written.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { IDIOMS } from "./code-scans/python.ts";
import { matchesGlob } from "./globs.ts";
import { placeOf, type Project, type RoleMap } from "./roles.ts";
import { fromBase, notSet as settingNotSet, STACK_FILE, typedProjects, UNSET_PROJECT, type Stack, type StackProject, type TypedProject } from "./stack.ts";
import { TOOL_MISSING } from "./turn-end/findings.ts";
import { locateProgram } from "./turn-end/test-runner.ts";
import { isTypeScriptFile, TYPE_CHECK, TypeCheck, typeScriptFor } from "./type-check.ts";
import { describeTypeCommand, typeCommandStates, type TypeCommandState } from "./type-command.ts";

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
    const included = types.filesIn(join(roles.base, config));
    if (included === null) flagged = true;
    lines.push(included === null ? `! typeConfig ${entry.typeConfig[index] ?? config}: ${config} cannot be read` : `  typeConfig ${entry.typeConfig[index] ?? config}: ${plural(included, "file")}`);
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

/** The line of a project a command type-checks: its checker with the version it says here, or what is not set or not found. */
function typeCommandLine(state: TypeCommandState): { line: string; notSet: string[] } {
  if (state.kind === "ready") return { line: `  types.checker ${describeTypeCommand(state)}`, notSet: [] };
  const key = `projects.${state.name}.types`;
  // A program that is not on this machine is not a mistake in the stack: as for a test command.
  return state.off.tag === TOOL_MISSING ? { line: `  types: ${state.off.reason}`, notSet: [] } : { line: `  types: not set: the type check (${TYPE_CHECK.id}) skips this project`, notSet: [key] };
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

/** A list left out, said as `/zita status` and the gates say it, with what that turns off and how to say the repo has none. */
const leftOut = (key: string, turnsOff: string) => `  ${settingNotSet(key).reason}: ${turnsOff}`;

/** A project's manifests, each with its format, or that it is not a file of the repo; and its installed folders, each with whether it is there. */
async function packageLines(base: string, project: Project, entry: StackProject, files: ReadonlySet<string>): Promise<{ lines: string[]; flagged: boolean; notSet: string[] }> {
  const lines: string[] = [];
  const notSet: string[] = [];
  let flagged = false;
  const inRepo = (path: string) => fromBase(project.root, path);
  if (entry.manifests === null) {
    lines.push(leftOut(`projects.${project.name}.manifests`, "no new dependency of this project is reported (PRD-18), and no dead code is looked for from a manifest of its own (SIM-1); write [] when it has no manifest"));
    notSet.push(`projects.${project.name}.manifests`);
  } else if (entry.manifests.length === 0) lines.push("  manifests: none listed: the project has no manifest");
  for (const manifest of entry.manifests ?? []) {
    const found = files.has(inRepo(manifest.path));
    if (!found) flagged = true;
    lines.push(found ? `  manifests ${manifest.path}: ${manifest.format}` : `! manifests ${manifest.path}: ${inRepo(manifest.path)} is not a file of the repo`);
  }
  if (entry.installed === null) {
    lines.push(leftOut(`projects.${project.name}.installed`, "the push gates that work on a copy of the tree are off, and the import graph of a TypeScript project; write [] when it installs nothing"));
    notSet.push(`projects.${project.name}.installed`);
  } else if (entry.installed.length === 0) lines.push("  installed: none listed: the project installs nothing");
  for (const folder of entry.installed ?? []) {
    const there = await stat(join(base, inRepo(folder))).then((found) => found.isDirectory(), () => false);
    lines.push(`  installed ${folder}: ${there ? "found" : "not on this machine: nothing is linked from it"}`);
  }
  return { lines, flagged, notSet };
}

/** The lockfile globs, each with the files it matches. */
function fileLines(stack: Stack, files: readonly string[]): { lines: string[]; notSet: string[] } {
  const { lockfiles } = stack.files;
  if (lockfiles === null) return { lines: [leftOut("files.lockfiles", "the size of a change is not measured (CTX-1); write [] when the repo has no lockfile")], notSet: ["files.lockfiles"] };
  if (lockfiles.length === 0) return { lines: ["  files.lockfiles: none listed: the repo has no lockfile"], notSet: [] };
  const count = (glob: string) => files.filter((file) => matchesGlob(file, glob)).length;
  return { lines: lockfiles.map((glob) => `  files.lockfiles ${glob}: ${count(glob) === 0 ? "matches no file" : plural(count(glob), "file")}`), notSet: [] };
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
  if (roles.projects.length === 0) lines.push("The role map names no project, so the stack has no project to describe: map the roles first.");
  let flagged = stack.flags.length > 0;
  const notSet: string[] = [];
  const typed = typedProjects(stack, roles);
  const types = new TypeCheck(roles, typed);
  const listed = new Set(files);
  const typeCommands = await typeCommandStates({ base: roles.base, stack, roles, env });
  try {
    for (const project of roles.projects) {
      const entry = stack.projects.get(project.name) ?? UNSET_PROJECT;
      lines.push("", `Project ${project.name} (${project.root}): language ${entry.language ?? "not set: no check that parses code reads this project"}`);
      if (entry.language === null) notSet.push(`projects.${project.name}.language`);
      if (entry.language === "typescript") {
        const own = typedLines(project, entry, typed.find((each) => each.name === project.name), types, roles, files);
        lines.push(...own.lines);
        notSet.push(...own.notSet);
        flagged ||= own.flagged;
      }
      const command = typeCommands.find((state) => (state.kind === "off" ? state.name : state.project.name) === project.name);
      if (command !== undefined) {
        const shown = typeCommandLine(command);
        lines.push(shown.line);
        notSet.push(...shown.notSet);
      }
      const tests = await testLines(roles.base, project, entry, env);
      lines.push(...tests.lines);
      notSet.push(...tests.notSet);
      const packages = await packageLines(roles.base, project, entry, listed);
      lines.push(...packages.lines);
      notSet.push(...packages.notSet);
      flagged ||= packages.flagged;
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

  const lockfiles = fileLines(stack, files);
  lines.push("", "Files:", ...lockfiles.lines);
  notSet.push(...lockfiles.notSet);

  if (stack.flags.length > 0) {
    lines.push("", `Ignored (${String(stack.flags.length)}): zita does not read these entries.`);
    for (const flag of stack.flags) lines.push(`! ${flag}`);
  }
  lines.push("", notSet.length === 0 ? "Nothing is left out." : `Not set (${String(notSet.length)}): ${notSet.join(", ")}. Each turns off the checks that read it; /zita status says which.`);
  lines.push(flagged ? `Fix the lines marked ! before writing .zita/${STACK_FILE}.` : `Nothing to fix: zita would read .zita/${STACK_FILE} as shown.`);
  return { lines, flagged };
}
