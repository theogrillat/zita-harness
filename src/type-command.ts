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
import { checkedByCommand, FILES_PLACEHOLDER, missingSetting, notSet, STACK_FILE, typeCommandText, typesSetting, type CommandChecker, type Language, type Stack, type TypeCommand } from "./stack.ts";
import { execTool, locateCommandProgram, type ToolRun } from "./tools.ts";
import { passedTimeLimit, timeLimitMs, type Thresholds } from "./thresholds.ts";
import { TOOL_MISSING, type Off } from "./turn-end/findings.ts";
import { printedBy } from "./turn-end/report.ts";
import type { Repo } from "./turn-end/repo.ts";
import { isTypeScriptFile } from "./type-check.ts";

/** The reader of each command checker, picked by `types.checker`. */
const READERS: Record<CommandChecker, CheckerReader> = { mypy: MYPY };

/** The reader of a command checker. */
export const readerOf = (checker: CommandChecker): CheckerReader => READERS[checker];

/** A Python stub file: types for a module, which a Python type checker reads like its source. */
const isPythonStub = (path: string) => path.endsWith(".pyi");

/** Whether a type checker of `language` reads `path`. */
function isChecked(language: Language, path: string): boolean {
  switch (language) {
    case "python":
      return isPythonSource(path) || isPythonStub(path);
    case "typescript":
      return isTypeScriptFile(path);
  }
}

/** A role-map project the stack says is in a language a command checks. */
export interface CheckedProject {
  name: string;
  /** Relative to the folder holding `.zita/`. */
  root: string;
  language: Language;
}

/** The project names no type command: the type check is off there until `setting` is written. */
interface NotSet {
  kind: "not set";
  project: CheckedProject;
  /** The stack setting to write. */
  setting: string;
}

/** The project's command names a program that is not on this machine: the type check is off there. */
interface Missing {
  kind: "missing";
  project: CheckedProject;
  command: TypeCommand;
  /** Where the program was looked for, and what to do. */
  reason: string;
}

/** A project's command, with its program found on this machine. */
interface Ready {
  kind: "ready";
  project: CheckedProject;
  command: TypeCommand;
  /** Where the program is. */
  path: string;
}

/** What the stack says of the type check in one project a command checks: its command, or that none is set. */
export type NamedTypeCommand = { kind: "named"; project: CheckedProject; command: TypeCommand } | NotSet;

/** The same on this machine: the command's program was found, or the type check is off there. */
export type LocatedTypeCommand = Ready | Missing | NotSet;

/** Why the type check is off in a project: the tag `/zita status` shows, and the reason with what to do. */
function offOf(command: NotSet | Missing): Off {
  switch (command.kind) {
    case "not set":
      return notSet(command.setting);
    case "missing":
      return { tag: TOOL_MISSING, reason: command.reason };
  }
}

/**
 * The role-map projects the stack says are in a language a command checks,
 * in the role map's order, each with its command or the setting it lacks.
 */
export function namedTypeCommands(stack: Stack, roles: RoleMap): NamedTypeCommand[] {
  return roles.projects.flatMap((mapped): NamedTypeCommand[] => {
    const entry = stack.projects.get(mapped.name);
    if (entry === undefined || entry.language === null || !checkedByCommand(entry.language)) return [];
    const project = { name: mapped.name, root: mapped.root, language: entry.language };
    return [entry.typeCommand === null ? { kind: "not set", project, setting: typesSetting(mapped.name) } : { kind: "named", project, command: entry.typeCommand }];
  });
}

/** Where the type commands are read from and looked for: the stack, the role map (its base is the folder holding `.zita/`) and the machine. */
export interface TypeCommandPlace {
  stack: Stack;
  roles: RoleMap;
  env: NodeJS.ProcessEnv;
}

/**
 * The same projects, with each command's program looked for: a path from the
 * project's root when it has a `/`, else on `PATH`. A program that is not
 * there turns the type check off in that project, with where it was looked for.
 */
export async function locateTypeCommands({ stack, roles, env }: TypeCommandPlace): Promise<LocatedTypeCommand[]> {
  const located: LocatedTypeCommand[] = [];
  for (const named of namedTypeCommands(stack, roles)) {
    if (named.kind === "not set") {
      located.push(named);
      continue;
    }
    const { project, command } = named;
    const program = await locateCommandProgram(resolve(roles.base, project.root), command.program, env);
    if ("path" in program) located.push({ kind: "ready", project, command, path: program.path });
    else {
      const reason = `the type command of ${project.name}: its program ${command.program} is not found ${program.notFound}. Install it, or fix it in .zita/${STACK_FILE}`;
      located.push({ kind: "missing", project, command, reason });
    }
  }
  return located;
}

/** Where the type check reads: nowhere, with why as `/zita status` tags it; or somewhere, with each project a command would check where it is off (`api: tool missing`). */
export type TypeCheckReach = { off: string } | { off: null; skips: readonly string[] };

/**
 * Where the type check reads, by the stack: the TypeScript projects in zita's
 * process, and each project a command checks. `commands` is those projects as
 * found on this machine, or as the stack names them when the machine was not
 * asked.
 */
export function typeCheckReach(stack: Stack, roles: RoleMap, commands: readonly (NamedTypeCommand | LocatedTypeCommand)[] = namedTypeCommands(stack, roles)): TypeCheckReach {
  const unset = commands.flatMap((command) => (command.kind === "not set" ? [command] : []));
  const missing = commands.flatMap((command) => (command.kind === "missing" ? [command] : []));
  const noTypeScript = typeScriptOff(stack, roles);
  if (noTypeScript === null || unset.length + missing.length < commands.length)
    return { off: null, skips: commands.flatMap((command) => (command.kind === "not set" || command.kind === "missing" ? [`${command.project.name}: ${offOf(command).tag}`] : [])) };
  // No project a command would check: as for a check that reads only TypeScript.
  if (commands.length === 0) return { off: noTypeScript };
  if (missing.length > 0) return { off: TOOL_MISSING };
  // Every setting to write, in the role map's order: a language or a config for one project, a type command for another.
  const keys = roles.projects.flatMap((project) => unset.find((command) => command.project.name === project.name)?.setting ?? missingSetting(stack, project.name) ?? []);
  return { off: notSet(keys.join(", ")).tag };
}

/** One error of a command checker, placed: its line, and the line's text when the file can be read. */
export interface CommandError {
  /** 1-based; null when the error is about the whole file. */
  line: number | null;
  code: string | null;
  message: string;
  /** The flagged line as it is in the file, trimmed; the message when there is no line to quote. */
  quote: string;
}

/** A project's root, in the form the repo's paths use. */
const rootOf = (project: CheckedProject) => posix.normalize(project.root.split("\\").join("/")).replace(/\/$/, "");

/** `file`, as a checker run in `cwd` printed it, relative to `base`; null when it is outside the base, or in `.zita/`. */
function fromBase(base: string, cwd: string, file: string): string | null {
  const path = relative(base, resolve(cwd, file));
  if (path === "" || path === ".." || path.startsWith(`..${sep}`) || path.split(sep).includes(".zita")) return null;
  return path.split(sep).join("/");
}

/**
 * The arguments a project's command is run with on a change, `{files}`
 * replaced by the changed files of the project its checker reads that still
 * exist, as paths from its root. Null when the change gives it nothing to
 * run: it touches no file of the project, or, for a command that takes
 * `{files}`, none the checker reads.
 */
function argsOn(project: CheckedProject, args: readonly string[], repo: Repo, roles: RoleMap): string[] | null {
  const touched = repo.changedFiles.filter((file) => placeOf(roles, file.path).project === project.name);
  if (touched.length === 0) return null;
  if (!args.includes(FILES_PLACEHOLDER)) return [...args];
  const root = rootOf(project);
  const files = touched.filter((file) => file.kind !== "deleted" && isChecked(project.language, file.path)).map((file) => posix.relative(root, file.path));
  return files.length === 0 ? null : args.flatMap((arg) => (arg === FILES_PLACEHOLDER ? files : [arg]));
}

/**
 * The projects a command would check where the type check is off, when the
 * change would have run it there, each with why: said at the gate, never
 * silently skipped. A project with no command is read as one whose command
 * takes `{files}`: it would have run on a changed file its checker reads.
 */
export function typeCommandsSkipped(commands: readonly LocatedTypeCommand[], repo: Repo, roles: RoleMap): string[] {
  return commands.flatMap((command) => {
    if (command.kind === "ready") return [];
    const args = command.kind === "missing" ? command.command.args : [FILES_PLACEHOLDER];
    return argsOn(command.project, args, repo, roles) === null ? [] : [offOf(command).reason];
  });
}

/** Runs a program and waits for it, stopping it after `timeoutMs`: `execTool`, or a test's stand-in. */
export type Exec = (file: string, args: readonly string[], cwd: string, timeoutMs: number) => Promise<ToolRun>;

/** The time limit on one run of a project's type command. */
const TYPE_LIMIT = "type-command-seconds-max";

/**
 * Runs one project's type command on the change, from the project's root, and
 * reads what it reported: the errors per file, paths relative to the base,
 * in the order the checker gave them. Null when the change gives it nothing
 * to run.
 *
 * A command that cannot start, that runs past its time limit (the
 * `type-command-seconds-max` threshold), or whose run its reader does not
 * read as a check, did not run: this throws, and the check says so.
 */
export async function runTypeCommand(
  { project, command, path: program }: Ready,
  repo: Repo,
  roles: RoleMap,
  thresholds: Thresholds,
  exec: Exec = (file, args, cwd, timeoutMs) => execTool(file, args, cwd, process.env, timeoutMs),
): Promise<{ file: string; errors: CommandError[] }[] | null> {
  const args = argsOn(project, command.args, repo, roles);
  if (args === null) return null;
  const cwd = resolve(roles.base, project.root);
  const run = await exec(program, args, cwd, timeLimitMs(thresholds, TYPE_LIMIT));
  const name = `the type command of ${project.name} (${command.checker})`;
  if (run.timedOut === true) throw new Error(passedTimeLimit(`${name}, run as ${typeCommandText(command)},`, TYPE_LIMIT, thresholds));
  if (run.error !== undefined) {
    const tooLong = run.error.includes("E2BIG") ? `: the list of files is too long for one command. Leave ${FILES_PLACEHOLDER} out, so the command checks the project as it names it` : "";
    throw new Error(`${name} could not start (${run.error})${tooLong}`);
  }
  const reader = readerOf(command.checker);
  const errors = reader.read(run);
  if (errors === null)
    throw new Error(`${name} failed (${run.status === null ? "killed" : `status ${String(run.status)}`}) and printed no report zita reads: ${printedBy(run)}. ${reader.needs}; fix types.command in .zita/${STACK_FILE}`);
  const lines = new Map<string, string[] | null>();
  const linesOf = (path: string) => {
    if (!lines.has(path)) lines.set(path, repo.read(path)?.split("\n") ?? null);
    return lines.get(path) ?? null;
  };
  const found = new Map<string, CommandError[]>();
  for (const error of errors) {
    const path = fromBase(roles.base, cwd, error.file);
    if (path === null) continue;
    const text = error.line === null ? undefined : linesOf(path)?.[error.line - 1]?.trim();
    const placed = { line: error.line, code: error.code, message: error.message, quote: text !== undefined && text.length > 0 ? text : error.message };
    found.set(path, [...(found.get(path) ?? []), placed]);
  }
  return [...found].map(([file, inFile]) => ({ file, errors: inFile }));
}

/** A project's type command as `/zita status` shows it: its checker with the version it says (null when it did not say it), or why the type check is off there. */
export type ShownTypeCommand = (Ready & { version: string | null }) | Missing | NotSet;

/** How long a command may take to say its version. One that does not read the version arguments would run its whole check. */
const VERSION_TIMEOUT_MS = 10_000;

/** The version a ready command's checker says: the command run with the checker's version arguments in place of `{files}`, or after its own arguments when it takes none. */
async function versionOf({ project, command, path }: Ready, roles: RoleMap, env: NodeJS.ProcessEnv): Promise<string | null> {
  const reader = readerOf(command.checker);
  const args = command.args.includes(FILES_PLACEHOLDER) ? command.args.flatMap((arg) => (arg === FILES_PLACEHOLDER ? reader.versionArgs : [arg])) : [...command.args, ...reader.versionArgs];
  const run = await execTool(path, args, resolve(roles.base, project.root), env, VERSION_TIMEOUT_MS);
  return run.error === undefined && run.status === 0 ? reader.version(run.stdout) : null;
}

/** For `/zita status`: each project a command checks, with its checker's version on this machine. */
export async function shownTypeCommands(where: TypeCommandPlace): Promise<ShownTypeCommand[]> {
  const shown: ShownTypeCommand[] = [];
  for (const command of await locateTypeCommands(where)) shown.push(command.kind === "ready" ? { ...command, version: await versionOf(command, where.roles, where.env) } : command);
  return shown;
}

/** A project's type command as one line: the command and where its program is, or why the type check is off there. */
export function describeTypeCommand(command: LocatedTypeCommand): string {
  return command.kind === "ready" ? `types.command ${typeCommandText(command.command)} (program at ${command.path})` : `off: ${offOf(command).reason}`;
}

/** The lines `/zita status` shows for the projects a command checks: each one's checker and version, or why the type check is off there. */
export function describeTypeCommands(commands: readonly ShownTypeCommand[]): string[] {
  if (commands.length === 0) return [];
  const version = (command: Ready & { version: string | null }) => {
    const { checker } = command.command;
    return command.version === null ? `${checker}, version not read (${readerOf(checker).versionArgs.join(" ")} did not print it)` : `${checker} ${command.version}`;
  };
  return [
    `Checked at turn end, commit and push by the command their types.command names in .zita/${STACK_FILE}, read as their types.checker says:`,
    ...commands.map((command) => `- ${command.project.name}: ${command.kind === "ready" ? `${version(command)}; ` : ""}${describeTypeCommand(command)}`),
  ];
}
