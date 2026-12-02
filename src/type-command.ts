/**
 * The type check (BLD-1) of a project whose checker is the repo's own
 * program: `.zita/stack.json` names the checker (`types.checker`, which picks
 * the reader) and the command that runs it (`types.command`).
 *
 * Nothing is guessed. zita does not look for a checker, or for a file that
 * would say a project uses one: a project the stack says is in a language a
 * command checks, with no `types`, has BLD-1 off there, and the reason names
 * the setting. The command runs at the gates (turn end, commit, push) from
 * the project's root, with no shell. With `{files}` it gets the changed files
 * of the project in its language; without, it runs as written, on whatever it
 * names. Every error it reports in a file under the base is a finding.
 */
import { posix, relative, resolve, sep } from "node:path";
import type { CheckerReader } from "./checker-reader.ts";
import { isPythonSource } from "./code-scans/python.ts";
import { typeScriptOff } from "./code-scans/stack.ts";
import { MYPY } from "./mypy.ts";
import { placeOf, type RoleMap } from "./roles.ts";
import { checkedByCommand, FILES_PLACEHOLDER, missingSetting, notSet, STACK_FILE, type CommandChecker, type Language, type Stack } from "./stack.ts";
import { execTool, locateNamed, type ToolRun } from "./tools.ts";
import { TOOL_MISSING, type Off } from "./turn-end/findings.ts";
import { PREVIEW_LENGTH } from "./turn-end/report.ts";
import type { Repo } from "./turn-end/repo.ts";
import { isTypeScriptFile } from "./type-check.ts";

/** The reader of each command checker, picked by `types.checker`. */
const READERS: Record<CommandChecker, CheckerReader> = { mypy: MYPY };

/** Whether a file is source in `language`: what a type checker of that language reads. */
export function isSource(language: Language, path: string): boolean {
  switch (language) {
    case "python":
      return isPythonSource(path);
    case "typescript":
      return isTypeScriptFile(path);
  }
}

/** A role-map project whose types a command of the repo's checks. */
export interface CommandProject {
  name: string;
  /** Relative to the folder holding `.zita/`. */
  root: string;
  language: Language;
  checker: CommandChecker;
  /** The program, then its arguments, as the stack writes them. */
  args: readonly string[];
}

/** A project a command would check, where the type check is off, and why. */
interface CommandOff {
  kind: "off";
  name: string;
  language: Language;
  off: Off;
}

/** What the stack says of the type check in one project a command checks: its command, or the setting to write. */
export type NamedTypes = { kind: "named"; project: CommandProject } | CommandOff;

/** The same on this machine: the command's program was found, or the type check is off there. */
export type CommandTypes = { kind: "ready"; project: CommandProject; program: string } | CommandOff;

/**
 * The role-map projects the stack says are in a language a command checks,
 * in the role map's order, each with its command or the setting it lacks.
 */
export function namedTypeCommands(stack: Stack, roles: RoleMap): NamedTypes[] {
  return roles.projects.flatMap((project): NamedTypes[] => {
    const entry = stack.projects.get(project.name);
    if (entry === undefined || entry.language === null || !checkedByCommand(entry.language)) return [];
    const { language, typeCommand } = entry;
    if (typeCommand === null) return [{ kind: "off", name: project.name, language, off: notSet(`projects.${project.name}.types`) }];
    return [{ kind: "named", project: { name: project.name, root: project.root, language, checker: typeCommand.checker, args: typeCommand.args } }];
  });
}

/** Where the type commands are looked for: the folder holding `.zita/`, the stack and the role map. */
export interface TypeCommandPlace {
  base: string;
  stack: Stack;
  roles: RoleMap;
  env: NodeJS.ProcessEnv;
}

/**
 * The same projects, with each command's program looked for: a path from the
 * project's root when it has a `/`, else on `PATH`. A program that is not
 * there turns the type check off in that project, with where it was looked for.
 */
export async function locateTypeCommands({ base, stack, roles, env }: TypeCommandPlace): Promise<CommandTypes[]> {
  const located: CommandTypes[] = [];
  for (const named of namedTypeCommands(stack, roles)) {
    if (named.kind === "off") {
      located.push(named);
      continue;
    }
    const { project } = named;
    const program = await locateNamed(resolve(base, project.root), project.args[0] ?? "", env);
    if ("path" in program) located.push({ kind: "ready", project, program: program.path });
    else {
      const reason = `the type command of ${project.name}: its program ${project.args[0] ?? ""} is not found ${program.notFound}. Install it, or fix it in .zita/${STACK_FILE}`;
      located.push({ kind: "off", name: project.name, language: project.language, off: { tag: TOOL_MISSING, reason } });
    }
  }
  return located;
}

/** Where the type check reads: why it reads no project at all, or the projects it is off in while it reads another. */
export interface TypeCheckReach {
  /** Why it reads no project, as `/zita status` tags it; null when it reads one. */
  off: string | null;
  /** Each project a command would check where it is off, with why: `api: tool missing`. Empty when `off` is set. */
  skips: string[];
}

/**
 * Where the type check reads, by the stack: the TypeScript projects in zita's
 * process, and each project a command checks. `commands` is those projects as
 * found on this machine, or as the stack names them when the machine was not
 * asked.
 */
export function typeCheckReach(stack: Stack, roles: RoleMap, commands: readonly (NamedTypes | CommandTypes)[] = namedTypeCommands(stack, roles)): TypeCheckReach {
  const off = commands.flatMap((command) => (command.kind === "off" ? [command] : []));
  const noTypeScript = typeScriptOff(stack, roles);
  if (noTypeScript === null || off.length < commands.length) return { off: null, skips: off.map((command) => `${command.name}: ${command.off.tag}`) };
  // No project a command would check: as for a check that reads only TypeScript.
  if (commands.length === 0) return { off: noTypeScript, skips: [] };
  const missing = off.filter((command) => command.off.tag === TOOL_MISSING);
  if (missing.length > 0) return { off: TOOL_MISSING, skips: [] };
  // Every setting to write, in the role map's order: a language or a config for one, a type command for another.
  const keys = roles.projects.flatMap((project) => (off.some((command) => command.name === project.name) ? [`projects.${project.name}.types`] : (missingSetting(stack, project.name) ?? [])));
  return { off: notSet(keys.join(", ")).tag, skips: [] };
}

/** One error of a command checker, placed: its line, and the line's text when the file can be read. */
export interface CommandError {
  /** 1-based; 0 when the error has no line. */
  line: number;
  code: string | null;
  message: string;
  /** The flagged line as it is in the file, trimmed; the message when the line cannot be read. */
  quote: string;
}

/** A project's root, in the form the repo's paths use. */
const rootOf = (project: CommandProject) => posix.normalize(project.root.split("\\").join("/")).replace(/\/$/, "");

/** `file`, as a checker run in `cwd` printed it, relative to `base`; null when it is outside the base, or in `.zita/`. */
function fromBase(base: string, cwd: string, file: string): string | null {
  const path = relative(base, resolve(cwd, file));
  if (path === "" || path === ".." || path.startsWith(`..${sep}`) || path.split(sep).includes(".zita")) return null;
  return path.split(sep).join("/");
}

/** What a failed command printed, for the finding that says it did not run. */
const printed = (run: ToolRun) => (run.stderr.trim() || run.stdout.trim()).slice(0, PREVIEW_LENGTH) || "it printed nothing";

/** Runs a program and waits for it: `execTool`, or a test's stand-in. */
export type Exec = (file: string, args: readonly string[], cwd: string) => Promise<ToolRun>;

/**
 * Runs one project's type command on the change, from the project's root, and
 * reads what it reported: the errors per file, paths relative to the base,
 * in the order the checker gave them. Null when it has nothing to run: the
 * change touches no file of the project, or, with `{files}`, none in its
 * language that still exists.
 *
 * A command that cannot start, or that fails and prints nothing its reader
 * reads, did not run: this throws, and the check says so. The exit status
 * alone says nothing: a checker may fail on notes, with no error.
 */
export async function runTypeCommand(
  { project, program }: Extract<CommandTypes, { kind: "ready" }>,
  repo: Repo,
  roles: RoleMap,
  exec: Exec = (file, args, cwd) => execTool(file, args, cwd),
): Promise<{ file: string; errors: CommandError[] }[] | null> {
  const root = rootOf(project);
  const touched = repo.changedFiles.filter((file) => placeOf(roles, file.path).project === project.name);
  if (touched.length === 0) return null;
  const files = touched.filter((file) => file.kind !== "deleted" && isSource(project.language, file.path)).map((file) => posix.relative(root, file.path));
  const takesFiles = project.args.includes(FILES_PLACEHOLDER);
  if (takesFiles && files.length === 0) return null;
  const cwd = resolve(roles.base, project.root);
  const run = await exec(program, project.args.slice(1).flatMap((arg) => (arg === FILES_PLACEHOLDER ? files : [arg])), cwd);
  const name = `the type command of ${project.name} (${project.checker})`;
  if (run.error !== undefined) {
    const tooLong = run.error.includes("E2BIG") ? `: the list of files is too long for one command. Leave ${FILES_PLACEHOLDER} out, so the command checks the project as it names it` : "";
    throw new Error(`${name} could not start (${run.error})${tooLong}`);
  }
  const reader = READERS[project.checker];
  const report = reader.read(run.stdout);
  if (run.status !== 0 && report === null)
    throw new Error(`${name} failed (${run.status === null ? "killed" : `status ${String(run.status)}`}) and printed no report zita reads: ${printed(run)}. ${reader.needs}; fix types.command in .zita/${STACK_FILE}`);
  const errors = report ?? [];
  const lines = new Map<string, string[] | null>();
  const linesOf = (path: string) => {
    if (!lines.has(path)) lines.set(path, repo.read(path)?.split("\n") ?? null);
    return lines.get(path) ?? null;
  };
  const found = new Map<string, CommandError[]>();
  for (const error of errors) {
    const path = fromBase(roles.base, cwd, error.file);
    if (path === null) continue;
    const text = error.line >= 1 ? (linesOf(path)?.[error.line - 1]?.trim() ?? "") : "";
    const placed = { line: Math.max(error.line, 0), code: error.code, message: error.message, quote: text === "" ? error.message : text };
    found.set(path, [...(found.get(path) ?? []), placed]);
  }
  return [...found].map(([file, inFile]) => ({ file, errors: inFile }));
}

/** A project's type command as `/zita status` shows it: off with why, or its checker with the version it says. */
export type TypeCommandState =
  | CommandOff
  /** `version` is null when the command did not say it. */
  | { kind: "ready"; project: CommandProject; program: string; version: string | null };

/** The version a ready command's checker says: the command run with the checker's version arguments in place of the files. */
async function versionOf({ project, program }: Extract<CommandTypes, { kind: "ready" }>, base: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const reader = READERS[project.checker];
  const given = project.args.slice(1);
  const args = given.includes(FILES_PLACEHOLDER) ? given.flatMap((arg) => (arg === FILES_PLACEHOLDER ? reader.versionArgs : [arg])) : [...given, ...reader.versionArgs];
  const run = await execTool(program, args, resolve(base, project.root), env);
  return run.error === undefined ? reader.version(run.stdout) : null;
}

/** For `/zita status` and `zita stack`: each project a command checks, with its checker's version on this machine. */
export async function typeCommandStates(where: TypeCommandPlace): Promise<TypeCommandState[]> {
  const states: TypeCommandState[] = [];
  for (const command of await locateTypeCommands(where)) states.push(command.kind === "off" ? command : { ...command, version: await versionOf(command, where.base, where.env) });
  return states;
}

/** A ready command, as it is named: its checker and version, then the command and where its program is. */
export function describeTypeCommand(state: Extract<TypeCommandState, { kind: "ready" }>): string {
  const { project } = state;
  const version = state.version === null ? `${project.checker}, version not read (${READERS[project.checker].versionArgs.join(" ")} did not print it)` : `${project.checker} ${state.version}`;
  return `${version}; types.command ${project.args.join(" ")} (program at ${state.program})`;
}

/** The lines `/zita status` shows for the projects a command checks: each one's checker and version, or why the type check is off there. */
export function describeTypeCommands(states: readonly TypeCommandState[]): string[] {
  if (states.length === 0) return [];
  return [
    `Checked at turn end, commit and push by the command their types.command names in .zita/${STACK_FILE}, read as their types.checker says:`,
    ...states.map((state) => (state.kind === "off" ? `- ${state.name}: off: ${state.off.reason}` : `- ${state.project.name}: ${describeTypeCommand(state)}`)),
  ];
}

/** Whether `/zita status` flags the type commands: a command whose program is not on this machine. */
export const typeCommandsFlagged = (states: readonly TypeCommandState[]): boolean => states.some((state) => state.kind === "off" && state.off.tag === TOOL_MISSING);
