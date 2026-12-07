/**
 * The repo's stack, read from `.zita/stack.json`: what zita cannot guess
 * about a repo's projects (their language, their commands) and its code (the
 * names of its test idioms), keyed by the role map's project names.
 *
 * `readStack` is the one reader. It never throws and never turns zita off:
 * a missing file gives no settings, an invalid one is named, and a bad entry
 * (an unknown key, a project roles.json does not name, a value of the wrong
 * kind) is flagged and ignored while the others hold. Nothing is guessed
 * without it.
 */
import { readFile } from "node:fs/promises";
import { isAbsolute, join, posix } from "node:path";
import { z } from "zod";
import { matchesGlob, validRelativeGlob } from "./globs.ts";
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

// ---- projects.<p>.typeConfig and types.compiler (TECH-375): what a TypeScript project is read with ----

/** A path from the project's root, as its test commands are. */
const FROM_ROOT = "must be a path from the project's root";
const FromRoot = z.string({ error: () => FROM_ROOT }).refine((path) => path !== "" && !isAbsolute(path), { message: FROM_ROOT });

/** The compiler configs a TypeScript project is read with: one path, or several, tried in the order written. */
const TypeConfigSchema = z
  .union([FromRoot, z.array(FromRoot).min(1, { error: () => `${FROM_ROOT}, or a list of them` })], { error: () => `${FROM_ROOT}, or a list of them` })
  .transform((value) => (typeof value === "string" ? [value] : value));

const TypesSchema = z.strictObject({
  /** The folder of the compiler package to load, in place of zita's own. */
  compiler: FromRoot.optional(),
  // types.checker and types.command (TECH-370): checked apart, by `readTypeCommand`.
  checker: z.unknown().optional(),
  command: z.unknown().optional(),
});

/** A project's `types`, once it has the shape zita reads. */
type Types = z.infer<typeof TypesSchema>;

/** One project's `types`; null when it is not set, or not of that shape: then it is flagged, and none of it is read. */
function readTypes(name: string, entry: Record<string, unknown>, flags: string[]): Types | null {
  if (entry["types"] === undefined) return null;
  const read = TypesSchema.safeParse(entry["types"]);
  if (read.success) return read.data;
  flags.push(`projects.${name}.types: ${read.error.issues.map((issue) => `${issue.path.join(".") || "types"}: ${issue.message}`).join("; ")}`);
  return null;
}

/** The language these two settings are read for. */
const TYPED: Language = "typescript";
// ---- end projects.<p>.typeConfig and types.compiler ----

// ---- projects.<p>.types.checker and types.command (TECH-370): the type checker a project is checked with ----

/**
 * The type checkers zita reads, and the language each one checks. `typescript`
 * runs in zita's process and is what a TypeScript project gets without naming
 * it. The others are the repo's own program, run by `types.command`.
 */
const CHECKERS = { typescript: "typescript", mypy: "python" } as const satisfies Record<string, Language>;
/** A type checker a project can name. */
type Checker = keyof typeof CHECKERS;
/** A checker run as the repo's command, whose output a reader of zita's reads. */
export type CommandChecker = Exclude<Checker, "typescript">;

const isChecker = (value: unknown): value is Checker => typeof value === "string" && Object.hasOwn(CHECKERS, value);

/** Whether a project in `language` gets its types checked by a command the repo names. */
export const checkedByCommand = (language: Language | null): boolean => Object.entries(CHECKERS).some(([checker, checked]) => checker !== "typescript" && checked === language);

/** In a type command: the changed files of the project in its language, from its root, one argument each. */
export const FILES_PLACEHOLDER = "{files}";

const A_LIST = "must be a list: the program, then its arguments";

/** A type checker's program and its arguments, run with no shell from the project's root. */
const TypeCommandSchema = z
  .tuple([z.string().min(1)], z.string().min(1), { error: () => A_LIST })
  .refine(([program]) => !program.includes(FILES_PLACEHOLDER), { message: "the program, the first item, takes no placeholder" })
  .refine(([, ...args]) => args.every((arg) => arg === FILES_PLACEHOLDER || !arg.includes(FILES_PLACEHOLDER)), {
    message: `${FILES_PLACEHOLDER} must be a whole argument: it stands for several files`,
  });

/** The checker a project names besides TypeScript, with the command that runs it. */
export interface TypeCommand {
  checker: CommandChecker;
  /** A path from the project's root when it has a `/`, else a name looked for on `PATH`. */
  program: string;
  /** With `{files}`, the changed files are checked; without, the command runs as written. */
  args: readonly string[];
}

/** A type command as the stack writes it, on one line. */
export const typeCommandText = (command: TypeCommand): string => [command.program, ...command.args].join(" ");

/** The setting a project a command checks lacks when it names none. */
export const typesSetting = (project: string): string => `projects.${project}.types`;

/**
 * One project's `types.checker` and `types.command`. A checker goes with its
 * language, and a command checker with its command: anything else is flagged
 * and ignored. `typescript` on a TypeScript project sets nothing more.
 */
function readTypeCommand(name: string, types: Types | null, language: Language | null, flags: string[]): TypeCommand | null {
  if (types === null) return null;
  const { checker, command } = types;
  const key = typesSetting(name);
  if (checker === undefined) {
    if (command !== undefined) flags.push(`${key}.command: read only with types.checker, which names the checker it runs`);
    return null;
  }
  if (!isChecker(checker)) {
    flags.push(`${key}.checker: must be ${Object.keys(CHECKERS).join(" or ")}`);
    return null;
  }
  if (CHECKERS[checker] !== language) {
    flags.push(`${key}.checker: ${checker} is read only when language is ${CHECKERS[checker]}`);
    return null;
  }
  if (checker === "typescript") {
    if (command !== undefined) flags.push(`${key}.command: read only with a checker the repo runs; ${checker} runs in zita's process`);
    return null;
  }
  if (command === undefined) {
    flags.push(`${key}.checker: ${checker} needs types.command, the command that runs it`);
    return null;
  }
  const read = TypeCommandSchema.safeParse(command);
  if (read.success) {
    const [program, ...args] = read.data;
    return { checker, program, args };
  }
  // An item that is not text is a list of the wrong kind; the list's own problems say themselves.
  const issue = read.error.issues[0];
  flags.push(`${key}.command: ${issue === undefined || issue.path.length > 0 ? A_LIST : issue.message}`);
  return null;
}

/** A project's type checker and command, as `/zita status` lists them; nothing for a project no command checks. */
function checkedText(project: StackProject): string {
  if (!checkedByCommand(project.language)) return "";
  return project.typeCommand === null ? "; types not set" : `; types.checker ${project.typeCommand.checker}; types.command ${typeCommandText(project.typeCommand)}`;
}
// ---- end projects.<p>.types.checker and types.command ----

// ---- projects.<p>.tests (TECH-368) ----

/** A fresh folder per run, for the reports. A runner that writes LCOV into a folder writes `lcov.info` there. */
export const REPORTS_PLACEHOLDER = "{reports}";
/** Where a test command writes its JUnit XML results: `{reports}/junit.xml`. */
export const JUNIT_PLACEHOLDER = "{junit}";
/** Where it writes LCOV coverage: `{reports}/lcov.info`. */
export const LCOV_PLACEHOLDER = "{lcov}";
/** The changed files under the project's root that play a role, one argument each, relative to that root. */
export const CHANGED_PLACEHOLDER = "{changed}";
/** The same files as absolute paths: for a command that moves the runner's root away from the project's (a `--root` or `--config` that points elsewhere). */
export const CHANGED_ABSOLUTE_PLACEHOLDER = "{changedAbsolute}";
/** The placeholders that stand for the changed files: each a whole argument, and only in `related`. */
export const CHANGED_PLACEHOLDERS = [CHANGED_PLACEHOLDER, CHANGED_ABSOLUTE_PLACEHOLDER] as const;

const PLACEHOLDERS = [REPORTS_PLACEHOLDER, JUNIT_PLACEHOLDER, LCOV_PLACEHOLDER, ...CHANGED_PLACEHOLDERS];

/** Whether an argument is one placeholder of the changed files. */
export const isChangedPlaceholder = (arg: string) => (CHANGED_PLACEHOLDERS as readonly string[]).includes(arg);

/** A program and its arguments, run with no shell from the project's root. */
const Command = z
  .array(z.string().min(1))
  .min(1)
  .refine((args) => !PLACEHOLDERS.some((placeholder) => (args[0] ?? "").includes(placeholder)), { message: "the program, the first item, takes no placeholder" })
  .refine((args) => args.some((arg) => arg.includes(JUNIT_PLACEHOLDER) || arg.includes(REPORTS_PLACEHOLDER)), {
    message: `the command must write its JUnit XML report to ${JUNIT_PLACEHOLDER}, or junit.xml in ${REPORTS_PLACEHOLDER}`,
  })
  .superRefine((args, context) => {
    for (const placeholder of CHANGED_PLACEHOLDERS)
      if (args.some((arg) => arg !== placeholder && arg.includes(placeholder)))
        context.addIssue({ code: "custom", message: `${placeholder} must be a whole argument: it stands for several files` });
  });

const TestsSchema = z.strictObject({
  /** The full suite. It runs at push when there is no `related`. */
  command: Command.superRefine((args, context) => {
    for (const placeholder of CHANGED_PLACEHOLDERS)
      if (args.includes(placeholder)) context.addIssue({ code: "custom", message: `the full suite takes no ${placeholder}: put that in related` });
  }),
  /** The tests the changed files affect. With it, the tests run at turn end and push; without it, only the full suite, at push. */
  related: Command.refine((args) => args.some(isChangedPlaceholder), { message: `related must take the changed files, ${CHANGED_PLACEHOLDERS.join(" or ")}` })
    .refine((args) => CHANGED_PLACEHOLDERS.some((placeholder) => !args.includes(placeholder)), {
      message: `related takes ${CHANGED_PLACEHOLDERS.join(" or ")}, not both: each stands for the same files`,
    })
    .optional(),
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

// ---- code (TECH-371): the names of the repo's test idioms, read by the checks that parse its code ----
const Names = z.array(z.string().min(1), { error: () => "must be a list of names" });

const CODE_KEYS = {
  /** In Python, the name prefixes of a test function, at the top level or in a class: `test`. */
  testCalls: Names,
  /** The method-name prefixes of an assertion call, `self.assertEqual(…)`. */
  assertCalls: Names,
  /** The method-name prefixes of an assertion on the calls a fake recorded, `mock.assert_called_once()`. */
  callAssertions: Names,
  /** The attributes a fake records its calls in, `mock.call_count`: an assertion that reads one checks calls. */
  callRecords: Names,
  /** The calls that, used as `with <call>:`, assert the code under them raises, `pytest.raises`. */
  raisesCalls: Names,
} as const;

export type CodeKey = keyof typeof CODE_KEYS;
const isCodeKey = (key: string): key is CodeKey => Object.hasOwn(CODE_KEYS, key);
// ---- end code ----

// ---- projects.<p>.manifests, projects.<p>.installed and files.lockfiles (TECH-377): the files of the repo's package managers ----

/** The formats zita reads a dependency manifest in. */
const MANIFEST_FORMATS = ["npm", "pep621", "poetry", "requirements"] as const;
export type ManifestFormat = (typeof MANIFEST_FORMATS)[number];

const ManifestSchema = z.strictObject({
  path: FromRoot,
  format: z.enum(MANIFEST_FORMATS, { error: () => `must be ${MANIFEST_FORMATS.slice(0, -1).join(", ")} or ${MANIFEST_FORMATS.at(-1) ?? ""}` }),
});
const ManifestsSchema = z.array(ManifestSchema, { error: () => "must be a list of manifests, each with its path and its format" });

/** One dependency manifest of a project, as the repo writes it: its path from the project's root, and the format it is read in. */
export type ProjectManifest = Readonly<z.infer<typeof ManifestSchema>>;

const InstalledSchema = z.array(FromRoot, { error: () => `must be a list of folders, each a path from the project's root` });

const FROM_BASE = "must be a list of globs from the folder holding .zita/";
const LockfilesSchema = z.array(z.string().refine(validRelativeGlob), { error: () => FROM_BASE });

/** The repo's file lists. */
export interface StackFiles {
  /** The files a package manager writes to pin versions: not written by hand, so not size, and a change to one can break any project's types. Null when not set or invalid. */
  readonly lockfiles: readonly string[] | null;
}

/** No file list: what a repo that sets none has. */
const NO_FILES: StackFiles = { lockfiles: null };

/** `issues` as one flag: each with where it is under `key`. */
const issuesText = (issues: readonly z.core.$ZodIssue[]) => issues.map((issue) => (issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`)).join("; ");

/** One project's `manifests` and `installed`; an invalid one is flagged and ignored. */
function readPackages(name: string, entry: Record<string, unknown>, flags: string[]): Pick<StackProject, "manifests" | "installed"> {
  const read = <T>(key: string, schema: z.ZodType<T>): T | null => {
    if (entry[key] === undefined) return null;
    const parsed = schema.safeParse(entry[key]);
    if (parsed.success) return parsed.data;
    flags.push(`projects.${name}.${key}: ${issuesText(parsed.error.issues)}`);
    return null;
  };
  return { manifests: read("manifests", ManifestsSchema), installed: read("installed", InstalledSchema) };
}

/** The `files` section; an unknown key or an invalid list is flagged and ignored. */
function readFiles(section: Record<string, unknown>, flags: string[]): StackFiles {
  const { lockfiles, ...others } = section;
  const read = lockfiles === undefined ? null : LockfilesSchema.safeParse(lockfiles);
  if (read?.success === false) flags.push(`files.lockfiles: ${FROM_BASE}`);
  for (const key of Object.keys(others)) flags.push(`files.${key}: not a setting zita knows`);
  return read?.success === true ? { lockfiles: read.data } : NO_FILES;
}

/** A manifest the stack lists, with its path from the folder holding `.zita/`, `/`-separated. */
export interface ListedManifest {
  /** The role-map project that lists it. */
  project: string;
  path: string;
  format: ManifestFormat;
}

/** `path`, written from a project's root, from the folder holding `.zita/`. */
export const fromBase = (root: string, path: string) => posix.normalize(posix.join(root, path)).replace(/\/+$/, "");

/**
 * The manifests the stack lists, in the role map's order, each once: one two
 * projects list is the first's. Nothing is guessed from the files: a manifest
 * no project lists is not one.
 */
export function manifestsOf(stack: Stack, roles: RoleMap): ListedManifest[] {
  const listed = new Map<string, ListedManifest>();
  for (const project of roles.projects)
    for (const manifest of stack.projects.get(project.name)?.manifests ?? []) {
      const path = fromBase(project.root, manifest.path);
      if (!listed.has(path)) listed.set(path, { project: project.name, path, format: manifest.format });
    }
  return [...listed.values()];
}

/**
 * The folders the stack says packages are installed in, from the folder
 * holding `.zita/`, each once, in the role map's order. Null when no project
 * says: that is not the same as a project that says it installs nothing.
 */
export function installedFolders(stack: Stack, roles: RoleMap): string[] | null {
  const listed = roles.projects.flatMap((project) => {
    const folders = stack.projects.get(project.name)?.installed ?? null;
    return folders === null ? [] : [folders.map((folder) => fromBase(project.root, folder))];
  });
  return listed.length === 0 ? null : [...new Set(listed.flat())];
}

/** Whether `path`, from the folder holding `.zita/`, is a lockfile the stack lists. With no list, no file is one. */
export function isLockfile(stack: Stack, path: string): boolean {
  return (stack.files.lockfiles ?? []).some((glob) => matchesGlob(path, glob));
}

/** Why a check that reads the setting `key` is off: the file is invalid, or the setting is not written. */
export function settingOff(stack: Stack, key: string): { tag: string; reason: string } {
  if (stack.problem !== null && stack.problem !== "missing") return { tag: `${STACK_FILE} is invalid`, reason: `${STACK_FILE} is invalid: ${stack.problem}` };
  return notSet(key);
}

/** The role-map projects the stack reads: those it gives a language or test commands. */
export function readProjects(stack: Stack, roles: RoleMap): string[] {
  return roles.projects.map((project) => project.name).filter((name) => {
    const entry = stack.projects.get(name);
    return entry !== undefined && (entry.language !== null || entry.tests !== null);
  });
}

/**
 * Why a check that reads the list `key` of `projects` is off: those that do
 * not set it, by name. With no such project, it is off while no project of
 * the stack sets it at all. Null otherwise: an empty list is an answer, which
 * says the project has no manifest, or installs nothing.
 */
export function notListed(stack: Stack, key: "manifests" | "installed", projects: readonly string[]): { tag: string; reason: string } | null {
  const unset = projects.filter((name) => (stack.projects.get(name)?.[key] ?? null) === null);
  if (unset.length > 0) return settingOff(stack, unset.map((name) => `projects.${name}.${key}`).join(", "));
  return projects.length > 0 || [...stack.projects.values()].some((project) => project[key] !== null) ? null : settingOff(stack, `projects.<p>.${key}`);
}

/** A project's manifests and installed folders, and the repo's lockfiles, as `/zita status` lists them. */
function packagesText(project: StackProject): string {
  const manifests = project.manifests === null ? "manifests not set" : `manifests ${project.manifests.map((manifest) => `${manifest.path} (${manifest.format})`).join(", ") || "none"}`;
  return `; ${manifests}; installed ${project.installed === null ? "not set" : project.installed.join(", ") || "none"}`;
}
const lockfilesText = (stack: Stack) => `- files.lockfiles: ${stack.files.lockfiles === null ? "not set" : stack.files.lockfiles.join(", ") || "none"}`;
// ---- end projects.<p>.manifests, projects.<p>.installed and files.lockfiles ----

/** The keys of one project's entry. Other tickets add theirs here. */
const PROJECT_KEYS = new Set(["language", "typeConfig", "types", "tests", "manifests", "installed"]);

/** The top-level sections of the file. */
const SECTIONS = new Set(["version", "projects", "code", "files"]);

/** What one project of the role map says about itself. Other tickets add their keys here. */
export interface StackProject {
  language: Language | null;
  /** A TypeScript project's compiler configs, as paths from its root, in the order they are tried; null when not set or invalid. */
  typeConfig: readonly string[] | null;
  /** The folder of a TypeScript project's own compiler package, from its root; null when not set or invalid: zita's own is used. */
  compiler: string | null;
  /** The project's test commands (TECH-368); null when not set or invalid. */
  tests: ProjectTests | null;
  /** The project's dependency manifests (TECH-377), each a path from its root and a format; null when not set or invalid. */
  manifests: readonly ProjectManifest[] | null;
  /** The folders the project's packages are installed in (TECH-377), from its root; null when not set or invalid. */
  installed: readonly string[] | null;
  /** The command checker that checks the project's types, and its command (TECH-370); null when not set or invalid. */
  typeCommand: TypeCommand | null;
}

/** A project the stack sets nothing for. */
export const UNSET_PROJECT: StackProject = { language: null, typeConfig: null, compiler: null, tests: null, manifests: null, installed: null, typeCommand: null };

/** The repo's stack settings, and what was wrong with them. */
export interface Stack {
  file: string;
  /** `missing`, or why the file is invalid; with a problem, no setting holds. `null` when it was read. */
  problem: string | null;
  /** The settings per role-map project, by name. */
  projects: ReadonlyMap<string, StackProject>;
  /** The names of the repo's idioms (TECH-371), each list there only when the file sets it validly. */
  code: Readonly<Partial<Record<CodeKey, readonly string[]>>>;
  /** The repo's file lists (TECH-377): its lockfiles. */
  files: StackFiles;
  /** Entries flagged and ignored, each with why. */
  flags: readonly string[];
}

const FileSchema = z.looseObject({
  version: z.literal(1, { error: () => "must be 1" }),
  projects: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  code: z.record(z.string(), z.unknown()).optional(),
  files: z.record(z.string(), z.unknown()).optional(),
});

/** Reads `<zitaDir>/stack.json` against the role map's projects. Never throws. */
export function readStack(zitaDir: string, roles: RoleMap): Promise<Stack> {
  return readStackFile(join(zitaDir, STACK_FILE), roles);
}

/** Reads `file`, a proposal anywhere on the machine or `.zita/stack.json` itself, as the stack of a repo mapped by `roles`. Never throws. */
export async function readStackFile(file: string, roles: RoleMap): Promise<Stack> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { file, problem: code === "ENOENT" ? "missing" : `cannot be read (${code ?? String(error)})`, projects: new Map(), code: {}, files: NO_FILES, flags: [] };
  }
  return parseStack(text, roles, file);
}

/** Reads `text` as the stack of a repo mapped by `roles`. Never throws. */
export function parseStack(text: string, roles: RoleMap, file: string = STACK_FILE): Stack {
  const empty = (problem: string): Stack => ({ file, problem, projects: new Map(), code: {}, files: NO_FILES, flags: [] });
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return empty(`not valid JSON: ${(error as Error).message}`);
  }
  const parsed = FileSchema.safeParse(data);
  if (!parsed.success) return empty(parsed.error.issues.map((issue) => `${issue.path.join(".") || "file"}: ${issue.message}`).join("; "));
  const flags = Object.keys(parsed.data)
    .filter((key) => !SECTIONS.has(key))
    .map((key) => `${key}: not a section zita knows`);
  const known = new Set(roles.projects.map((project) => project.name));
  const projects = new Map<string, StackProject>();
  for (const [name, entry] of Object.entries(parsed.data.projects ?? {})) {
    if (!known.has(name)) {
      flags.push(`projects.${name}: no project of that name in roles.json`);
      continue;
    }
    for (const key of Object.keys(entry).filter((field) => !PROJECT_KEYS.has(field))) flags.push(`projects.${name}.${key}: not a setting zita knows`);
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
    const typeConfig = readTypeConfig(name, entry, language, flags);
    // `types` is read once, for the compiler and for the checker and its command.
    const types = readTypes(name, entry, flags);
    const typed = { typeConfig, compiler: readCompiler(name, types, language, flags), typeCommand: readTypeCommand(name, types, language, flags) };
    projects.set(name, { language, ...typed, tests, ...readPackages(name, entry, flags) });
  }
  // code (TECH-371)
  const code: Partial<Record<CodeKey, readonly string[]>> = {};
  for (const [key, value] of Object.entries(parsed.data.code ?? {})) {
    if (!isCodeKey(key)) {
      flags.push(`code.${key}: not a setting zita knows`);
      continue;
    }
    const read = CODE_KEYS[key].safeParse(value);
    if (read.success) code[key] = read.data;
    else flags.push(`code.${key}: ${read.error.issues[0]?.message ?? "invalid"}`);
  }
  return { file, problem: null, projects, code, files: readFiles(parsed.data.files ?? {}, flags), flags };
}

/** Whether a setting read only for a TypeScript project sits on a project in another language: then it is flagged, and not read. */
function refusedElsewhere(name: string, key: string, language: Language | null, flags: string[]): boolean {
  if (language === null || language === TYPED) return false;
  flags.push(`projects.${name}.${key}: read only when language is ${TYPED}`);
  return true;
}

/** One project's `typeConfig`; set for another language, or invalid, it is flagged and ignored. */
function readTypeConfig(name: string, entry: Record<string, unknown>, language: Language | null, flags: string[]): StackProject["typeConfig"] {
  if (entry["typeConfig"] === undefined) return null;
  const read = TypeConfigSchema.safeParse(entry["typeConfig"]);
  if (!read.success) {
    flags.push(`projects.${name}.typeConfig: ${read.error.issues[0]?.message ?? "invalid"}`);
    return null;
  }
  return refusedElsewhere(name, "typeConfig", language, flags) ? null : read.data;
}

/** One project's `types.compiler`; set for another language, it is flagged and ignored. */
function readCompiler(name: string, types: Types | null, language: Language | null, flags: string[]): StackProject["compiler"] {
  if (types?.compiler === undefined) return null;
  return refusedElsewhere(name, "types.compiler", language, flags) ? null : types.compiler;
}

/**
 * A role-map project the stack says is TypeScript, with what it is read with:
 * paths from the folder holding `.zita/`, `/`-separated.
 */
export interface TypedProject {
  name: string;
  /** Its compiler configs, in the order they are tried. */
  configs: readonly string[];
  /** The folder of its own compiler package, or null: zita's own. */
  compiler: string | null;
}

/**
 * The projects of `roles` the stack says are TypeScript and names a config
 * for, in the role map's order. Nothing is guessed from the files: a project
 * with no `language`, or no `typeConfig`, is not one.
 */
export function typedProjects(stack: Stack, roles: RoleMap): TypedProject[] {
  return roles.projects.flatMap((project) => {
    const entry = stack.projects.get(project.name);
    if (entry === undefined || entry.language !== TYPED || entry.typeConfig === null) return [];
    const fromBase = (path: string) => posix.normalize(posix.join(project.root, path));
    return [{ name: project.name, configs: entry.typeConfig.map(fromBase), compiler: entry.compiler === null ? null : fromBase(entry.compiler) }];
  });
}

/**
 * The configs a file is read with, in the order they are tried, given the
 * role-map project it sits in: that project's, or every project's for a file
 * in no project (a config file beside a project's root, say).
 */
export function typeConfigsFor(typed: readonly TypedProject[], project: string | null): readonly string[] {
  if (project === null) return [...new Set(typed.flatMap((each) => each.configs))];
  return typed.find((each) => each.name === project)?.configs ?? [];
}

/**
 * The setting whose absence keeps `project` from being read in a language:
 * its `language`, or, for a TypeScript project, its `typeConfig`. Null when
 * neither is missing.
 */
export function missingSetting(stack: Stack, project: string): string | null {
  const entry = stack.projects.get(project);
  if (entry === undefined || entry.language === null) return `projects.${project}.language`;
  return entry.language === TYPED && entry.typeConfig === null ? `projects.${project}.typeConfig` : null;
}

/** Why `projects` are not read as TypeScript: the settings to write, or that the file is invalid. */
export function notTypeScript(stack: Stack, projects: readonly string[]): { tag: string; reason: string } {
  if (stack.problem !== null && stack.problem !== "missing") return { tag: `${STACK_FILE} is invalid`, reason: `${STACK_FILE} is invalid: ${stack.problem}` };
  return notSet(projects.flatMap((name) => missingSetting(stack, name) ?? []).join(", "));
}

/** Which projects a language's tools read: the ones the stack names, or none, with why. */
export type LanguageScope = { kind: "projects"; names: ReadonlySet<string> } | { kind: "off"; reason: string };

/**
 * The projects `stack` says are in `language`. Nothing is guessed: with no
 * stack file, an invalid one, or no project in `language`, none is read, and
 * the reason says why.
 */
export function projectsIn(stack: Stack, language: Language): LanguageScope {
  if (stack.problem !== null && stack.problem !== "missing") return { kind: "off", reason: `${STACK_FILE} is invalid: ${stack.problem}` };
  const names = projectsNamed(stack, language);
  return names.length > 0 ? { kind: "projects", names: new Set(names) } : { kind: "off", reason: notSet("projects.<p>.language").reason };
}

/** The projects the stack names as `language`, and only those: none without a stack file. */
export function projectsNamed(stack: Stack, language: Language): string[] {
  return [...stack.projects].filter(([, project]) => project.language === language).map(([name]) => name);
}

// ---- what /zita status shows (TECH-368) ----

/** Why a check is off when its setting is missing: the tag `/zita status` shows, and the reason with how to set it. */
export const notSet = (key: string) => ({ tag: `not set in .zita/${STACK_FILE}: ${key}`, reason: `not set in .zita/${STACK_FILE}: ${key} (${STACK_STAGE})` });

/** No settings: what a repo with no `stack.json` has. */
export const emptyStack = (zitaDir: string): Stack => ({ file: join(zitaDir, STACK_FILE), problem: "missing", projects: new Map(), code: {}, files: NO_FILES, flags: [] });

/** Why the file is invalid, or null when it was read or is missing. */
const invalid = (stack: Stack): string | null =>
  stack.problem === null || stack.problem === "missing" ? null : `${stack.file} is invalid: ${stack.problem}. None of its settings apply.`;

/** A TypeScript project's configs and compiler, as `/zita status` lists them; nothing for another language. */
function typedText(project: StackProject): string {
  if (project.language !== TYPED) return "";
  const configs = project.typeConfig === null ? "typeConfig not set" : `typeConfig ${project.typeConfig.join(", ")}`;
  return `; ${configs}; types.compiler ${project.compiler ?? "not set (zita's own)"}`;
}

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
    lines.push(`- ${name}: language ${project.language ?? "not set"}${typedText(project)}${checkedText(project)}; ${testsText}${packagesText(project)}`);
  }
  lines.push(lockfilesText(stack));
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
