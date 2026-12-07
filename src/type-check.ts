/**
 * The per-edit type check (BLD-1): the type errors in the file an edit touched.
 *
 * Nothing is guessed from the files: `.zita/stack.json` says which role-map
 * projects are TypeScript, and names the compiler configs each is read with
 * (`typeConfig`) and the compiler package to load (`types.compiler`). A file's
 * TypeScript project is the first config named for its role-map project that
 * includes it, following its project references. Each project is checked with
 * its own compiler settings and the compiler the stack names for it; zita's
 * own is used when it names none. The project's typed program is loaded on the
 * first edit in it and kept for the session, so a later check only rereads
 * what changed. A file that no named config includes is skipped.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, relative, resolve, sep } from "node:path";
import type * as TS from "typescript";
import { findCheck, type CheckDefinition } from "./checks.ts";
import { placeOf, type RoleMap } from "./roles.ts";
import { typeConfigsFor, type TypedProject } from "./stack.ts";

type TypeScript = typeof TS;

/** The check type errors are reported under. */
export const TYPE_CHECK: CheckDefinition = findCheck("BLD-1")!;

/** Where a finding sends the agent for the fix. */
const FIX = `${TYPE_CHECK.skill} › Fixing, not passing`;

/** The files the type check reads. */
const EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);

const MAX_QUOTE = 240;

/** Whether the type check reads `file`. */
export function isTypeScriptFile(file: string): boolean {
  return EXTENSIONS.has(extname(file).toLowerCase()) && !file.endsWith(".d.ts");
}

/** Which TypeScript checks a project, and the folder its package was loaded from. */
export type TypeScriptOrigin =
  /** The package the project's `types.compiler` names. */
  | { from: "project"; version: string; path: string }
  /** zita's own. `unloadable` is the package `types.compiler` names, when it could not be loaded; null when none is named. */
  | { from: "zita"; version: string; path: string; unloadable: string | null };

interface Loaded {
  ts: TypeScript;
  origin: TypeScriptOrigin;
  /** Shared by the projects on the same TypeScript, so they hold one copy of the library files. */
  registry: TS.DocumentRegistry;
}

/** The folder of zita's own TypeScript package. */
const OWN = dirname(createRequire(import.meta.url).resolve("typescript/package.json"));

/** Each TypeScript package loaded in this process, by its folder. One that did not load is tried again: it may be installed since. */
const packages = new Map<string, { ts: TypeScript; registry: TS.DocumentRegistry }>();

function load(folder: string): { ts: TypeScript; registry: TS.DocumentRegistry } | null {
  const known = packages.get(folder);
  if (known !== undefined) return known;
  try {
    const ts = createRequire(import.meta.url)(folder) as TypeScript;
    if (typeof ts.createLanguageService !== "function" || typeof ts.version !== "string") return null;
    const loaded = { ts, registry: ts.createDocumentRegistry() };
    packages.set(folder, loaded);
    return loaded;
  } catch {
    // Not a package that loads: the caller falls back.
    return null;
  }
}

/**
 * The TypeScript a project is checked with: the package in the folder
 * `compiler` (the project's `types.compiler`) when it loads, else zita's own.
 */
export function typeScriptFor(compiler: string | null): Loaded {
  const named = compiler === null ? null : load(resolve(compiler));
  if (compiler !== null && named !== null) return { ...named, origin: { from: "project", version: named.ts.version, path: resolve(compiler) } };
  const own = load(OWN);
  if (own === null) throw new Error(`zita's own TypeScript does not load from ${OWN}. Reinstall zita`);
  return { ...own, origin: { from: "zita", version: own.ts.version, path: OWN, unloadable: compiler } };
}

/** How `/zita status` names a TypeScript. */
export function describeOrigin(origin: TypeScriptOrigin): string {
  if (origin.from === "project") return `TypeScript ${origin.version} (the project's types.compiler, ${origin.path})`;
  const why = origin.unloadable === null ? "no types.compiler set" : `types.compiler ${origin.unloadable} could not be loaded`;
  return `TypeScript ${origin.version} (zita's own: ${why}, ${origin.path})`;
}

/** What is wrong with what the stack names for a TypeScript project: configs that are not there, a compiler that does not load. */
export interface TypedProblems {
  name: string;
  /** The named configs that do not exist, as paths from the base. */
  missingConfigs: readonly string[];
  /** The named compiler package that could not be loaded, as a path from the base; null when it loads or none is named. */
  unloadable: string | null;
}

/** The TypeScript projects of the stack that name a config that does not exist or a compiler that does not load, under `base`. */
export function typedProblems(base: string, typed: readonly TypedProject[]): TypedProblems[] {
  return typed
    .map((project) => ({
      name: project.name,
      missingConfigs: project.configs.filter((config) => !existsSync(resolve(base, config))),
      unloadable: project.compiler !== null && typeScriptFor(resolve(base, project.compiler)).origin.from === "zita" ? project.compiler : null,
    }))
    .filter((project) => project.missingConfigs.length > 0 || project.unloadable !== null);
}

/** One type error in the checked file. */
export interface TypeError {
  /** 1-based; 0 when the error has no position. */
  line: number;
  /** `TS2322`. */
  code: string;
  message: string;
  /** The error's text on its first line, as it appears there. */
  quote: string;
}

/** What a project looks like to `/zita status`. */
export interface ProjectInfo {
  /** The project's compiler config. */
  config: string;
  typescript: TypeScriptOrigin;
  files: number;
  /** How many times its program was loaded in this session. */
  loads: number;
  loadMs: number;
  checks: number;
  /** The time of the last check, the first one included the program's build. */
  lastCheckMs: number;
}

/** The result of checking one file. */
export interface TypeCheckResult {
  project: ProjectInfo;
  errors: TypeError[];
}

interface Project {
  info: ProjectInfo;
  loaded: Loaded;
  current: { parsed: TS.ParsedCommandLine };
  service: TS.LanguageService;
  /** The text of the file being checked, as the edit left it. */
  overlay: Map<string, { text: string; version: string }>;
  /**
   * While `checkProject` reads every file of the project, the files on disk
   * are taken as they were when it started: TypeScript asks whether the
   * program is up to date once, not once per file, which reads the version of
   * every file of the project for each file. The version is null otherwise:
   * each check asks. The language service's host reads it.
   */
  frozen: { version: string | null };
}

/** The type errors the project's program reports in `file`, whose text is `source`. */
function errorsIn(project: Project, file: string, source: string): TypeError[] {
  const diagnostics = [...project.service.getSyntacticDiagnostics(file), ...project.service.getSemanticDiagnostics(file)];
  const { ts } = project.loaded;
  const lines = source.split("\n");
  return diagnostics
    .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
    .map((diagnostic): TypeError => {
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
      if (diagnostic.file === undefined || diagnostic.start === undefined)
        return { line: 0, code: `TS${String(diagnostic.code)}`, message, quote: "" };
      const start = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
      const end = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start + (diagnostic.length ?? 0));
      const text = lines[start.line] ?? "";
      let quote = text.slice(start.character, end.line === start.line ? end.character : text.length).trim();
      if (quote.length === 0) quote = text.trim();
      return { line: start.line + 1, code: `TS${String(diagnostic.code)}`, message, quote: quote.slice(0, MAX_QUOTE) };
    });
}

function diskVersion(file: string): string {
  try {
    const stats = statSync(file);
    return `${String(stats.mtimeMs)}:${String(stats.size)}`;
  } catch {
    return "missing";
  }
}

/**
 * The session's TypeScript projects: the configs the stack names for the role
 * map's projects, and the projects those reference. Each is loaded on the
 * first check of a file in it and kept until `dispose`.
 */
export class TypeCheck {
  private readonly projects = new Map<string, Project>();
  private readonly configs = new Map<string, TS.ParsedCommandLine | null>();
  /** The files each read config includes, resolved. */
  private readonly members = new Map<string, ReadonlySet<string>>();
  /** The compiler package each config is read with, by config: the one named for its project, or for the project that references it; null for zita's own. */
  private readonly compilers = new Map<string, string | null>();
  /** The configs read fresh during the current `projectsOfEach`; null outside it. */
  private readFresh: Set<string> | null = null;

  private readonly base: string;
  private readonly roles: RoleMap;
  private readonly typed: readonly TypedProject[];
  /** Every config the stack names, resolved, in the role map's order. */
  readonly named: readonly string[];

  constructor(roles: RoleMap, typed: readonly TypedProject[]) {
    this.base = roles.base;
    this.roles = roles;
    this.typed = typed;
    for (const project of typed)
      for (const config of project.configs) {
        const file = resolve(this.base, config);
        if (!this.compilers.has(file)) this.compilers.set(file, project.compiler === null ? null : resolve(this.base, project.compiler));
      }
    this.named = [...this.compilers.keys()];
  }

  /** Whether this type check reads `typed` under `roles`: one built from an older stack or role map does not. */
  reads(roles: RoleMap, typed: readonly TypedProject[]): boolean {
    return roles.base === this.base && JSON.stringify(roles.projects) === JSON.stringify(this.roles.projects) && JSON.stringify(typed) === JSON.stringify(this.typed);
  }

  /** The projects loaded so far, in load order. */
  describe(): ProjectInfo[] {
    return [...this.projects.values()].map((project) => ({ ...project.info }));
  }

  /** Releases every loaded program. */
  dispose(): void {
    for (const project of this.projects.values()) project.service.dispose();
    this.projects.clear();
    this.configs.clear();
    this.members.clear();
  }

  /** The configs `file` may be read with, in the order they are tried: those the stack names for its role-map project. */
  private candidates(file: string): string[] {
    const path = relative(this.base, file).split(sep).join("/");
    return typeConfigsFor(this.typed, placeOf(this.roles, path).project).map((config) => resolve(this.base, config));
  }

  /** The TypeScript `config` is read with. */
  private compilerOf(config: string): Loaded {
    return this.projects.get(config)?.loaded ?? typeScriptFor(this.compilers.get(config) ?? null);
  }

  /**
   * The type errors in `file` (absolute) when its text is `source`. `null`
   * when the file is not TypeScript or no config named for it includes it.
   */
  check(file: string, source: string): TypeCheckResult | null {
    if (!isTypeScriptFile(file) || !this.inside(file)) return null;
    const config = this.configFor(file);
    if (config === null) return null;
    const project = this.projects.get(config) ?? this.open(config);
    if (project === null) return null;
    const started = performance.now();
    const version = `edit:${createHash("sha256").update(source).digest("hex")}`;
    project.overlay.set(resolve(file), { text: source, version });
    let errors: TypeError[];
    try {
      errors = errorsIn(project, file, source);
    } finally {
      // Read from disk again from now on: a later change by another means shows.
      project.overlay.delete(resolve(file));
    }
    project.info.checks += 1;
    project.info.lastCheckMs = performance.now() - started;
    return { project: { ...project.info }, errors };
  }

  /**
   * The configs of the projects holding `file` (absolute): the one the
   * per-edit check would use. For a file that no longer exists, every config
   * named for its role-map project, or, for a file in no project, the named
   * configs in a folder above it. Empty when there is none.
   */
  projectsOf(file: string): string[] {
    if (!this.inside(file)) return [];
    if (existsSync(file)) return isTypeScriptFile(file) ? [this.configFor(file)].flatMap((config) => config ?? []) : [];
    const path = relative(this.base, file).split(sep).join("/");
    const candidates = this.candidates(file);
    if (placeOf(this.roles, path).project !== null) return candidates;
    return candidates.filter((config) => !relative(dirname(config), file).startsWith(`..${sep}`));
  }

  /**
   * The configs of the projects holding any of `files` (absolute), as
   * `projectsOf` gives them, without duplicates. Each config is read fresh at
   * most once for the whole list: read again for each file a config does not
   * include, a change of thousands of files reads it thousands of times.
   */
  projectsOfEach(files: readonly string[]): string[] {
    this.readFresh = new Set();
    try {
      return [...new Set(files.flatMap((file) => this.projectsOf(file)))];
    } finally {
      this.readFresh = null;
    }
  }

  /** How many files `config` includes; `null` when it cannot be read. */
  filesIn(config: string): number | null {
    return this.parse(resolve(config), false)?.fileNames.length ?? null;
  }

  /** `configs` and every project they reference, at any depth, that exists. */
  withReferences(configs: Iterable<string>): string[] {
    const found = new Set<string>();
    const visit = (config: string) => {
      if (found.has(config) || !existsSync(config)) return;
      found.add(config);
      this.parse(config, false);
      for (const reference of this.references(config)) visit(reference);
    };
    for (const config of configs) visit(resolve(config));
    return [...found];
  }

  /** The projects that reference `config` directly, among `configs`. */
  referencedBy(config: string, configs: Iterable<string>): string[] {
    const target = resolve(config);
    return [...configs].filter((other) => {
      if (resolve(other) === target) return false;
      this.parse(resolve(other), false);
      return this.references(resolve(other)).includes(target);
    });
  }

  /**
   * Every type error in the files of the project `config`, as they are on
   * disk, under the base: the whole project, not one file. Files with no error
   * are left out. `null` when the config cannot be read.
   */
  checkProject(config: string): { project: ProjectInfo; files: { file: string; errors: TypeError[] }[] } | null {
    const project = this.projects.get(resolve(config)) ?? this.open(resolve(config));
    if (project === null) return null;
    // Read again: a file added since the last check joins the program.
    this.parse(resolve(config), true);
    const started = performance.now();
    project.frozen.version = `check:${randomUUID()}`;
    let files: { file: string; errors: TypeError[] }[];
    try {
      files = project.current.parsed.fileNames
        .map((name) => resolve(name))
        .filter((file) => isTypeScriptFile(file) && this.inside(file))
        .map((file) => ({ file, errors: errorsIn(project, file, project.loaded.ts.sys.readFile(file) ?? "") }))
        .filter(({ errors }) => errors.length > 0);
    } finally {
      project.frozen.version = null;
    }
    project.info.checks += 1;
    project.info.lastCheckMs = performance.now() - started;
    return { project: { ...project.info }, files };
  }

  private inside(file: string): boolean {
    const path = relative(this.base, file);
    return path !== "" && !path.startsWith(`..${sep}`) && path !== ".." && !path.split(sep).includes(".zita");
  }

  /** The config, read with its project's TypeScript; `null` when it cannot be read. `fresh` reads it again. */
  private parse(config: string, fresh: boolean): TS.ParsedCommandLine | null {
    if (!fresh && this.configs.has(config)) return this.configs.get(config)!;
    const { ts } = this.compilerOf(config);
    let parsed: TS.ParsedCommandLine | null = null;
    try {
      parsed = ts.getParsedCommandLineOfConfigFile(config, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined }) ?? null;
    } catch {
      parsed = null;
    }
    this.configs.set(config, parsed);
    this.members.set(config, new Set(parsed?.fileNames.map((name) => resolve(name)) ?? []));
    const project = this.projects.get(config);
    // A new file the config includes joins the loaded program.
    if (project !== undefined && parsed !== null) {
      project.current.parsed = parsed;
      project.info.files = parsed.fileNames.length;
    }
    return parsed;
  }

  /**
   * Whether `config`, read fresh once when it does not, includes `file`.
   * Inside `projectsOfEach`, a config already read fresh there is not read
   * again: the files do not move while it runs.
   */
  private includes(config: string, file: string): boolean {
    const target = resolve(file);
    if (this.parse(config, false) === null) return false;
    if (this.members.get(config)!.has(target)) return true;
    if (this.readFresh?.has(config) === true) return false;
    this.parse(config, true);
    this.readFresh?.add(config);
    return this.members.get(config)!.has(target);
  }

  /** The config of the project holding `file`: `config` itself, or one it references, at any depth. */
  private holder(config: string, file: string, seen: Set<string>): string | null {
    if (seen.has(config)) return null;
    seen.add(config);
    if (this.includes(config, file)) return config;
    for (const reference of this.references(config)) {
      const found = this.holder(reference, file, seen);
      if (found !== null) return found;
    }
    return null;
  }

  /** The projects a read config references, resolved, that exist. A referenced project is read with the compiler of the one that references it, unless the stack names it too. */
  private references(config: string): string[] {
    const parsed = this.configs.get(config);
    const { ts } = this.compilerOf(config);
    const targets = (parsed?.projectReferences ?? []).map((reference) => resolve(ts.resolveProjectReferencePath(reference))).filter((target) => existsSync(target));
    for (const target of targets) if (!this.compilers.has(target)) this.compilers.set(target, this.compilers.get(config) ?? null);
    return targets;
  }

  /** The first config named for `file` that includes it or references a project that does. */
  private configFor(file: string): string | null {
    const seen = new Set<string>();
    for (const config of this.candidates(file)) {
      const found = this.holder(config, file, seen);
      if (found !== null) return found;
    }
    return null;
  }

  private open(config: string): Project | null {
    const parsed = this.parse(config, false);
    if (parsed === null) return null;
    const started = performance.now();
    const loaded = this.compilerOf(config);
    const { ts } = loaded;
    const overlay = new Map<string, { text: string; version: string }>();
    /** The config as last read: a new file it includes joins the program. */
    const current = { parsed };
    const frozen: Project["frozen"] = { version: null };
    // `useSourceOfProjectReferenceRedirect` is a host method TypeScript reads but does not publish.
    const host: TS.LanguageServiceHost & { useSourceOfProjectReferenceRedirect(): boolean } = {
      // Empty, TypeScript reads each file's version to tell whether the program is up to date.
      getProjectVersion: () => frozen.version ?? "",
      getCompilationSettings: () => current.parsed.options,
      getScriptFileNames: () => current.parsed.fileNames,
      getProjectReferences: () => current.parsed.projectReferences,
      getScriptVersion: (file) => overlay.get(resolve(file))?.version ?? diskVersion(file),
      getScriptSnapshot: (file) => {
        const text = overlay.get(resolve(file))?.text ?? ts.sys.readFile(file);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => dirname(config),
      getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
      fileExists: (file) => overlay.has(resolve(file)) || ts.sys.fileExists(file),
      readFile: (file, encoding) => overlay.get(resolve(file))?.text ?? ts.sys.readFile(file, encoding),
      readDirectory: (...args) => ts.sys.readDirectory(...args),
      directoryExists: (dir) => ts.sys.directoryExists(dir),
      getDirectories: (dir) => ts.sys.getDirectories(dir),
      realpath: (file) => ts.sys.realpath?.(file) ?? file,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      // A referenced project is read from its sources, not from its build output.
      useSourceOfProjectReferenceRedirect: () => true,
    };
    const service = ts.createLanguageService(host, loaded.registry);
    // Build the program now, so the load is timed apart from the first check.
    service.getProgram();
    const project: Project = {
      info: { config, typescript: loaded.origin, files: parsed.fileNames.length, loads: 1, loadMs: 0, checks: 0, lastCheckMs: 0 },
      loaded,
      current,
      service,
      overlay,
      frozen,
    };
    project.info.loadMs = performance.now() - started;
    this.projects.set(config, project);
    return project;
  }
}

/** What a type error's finding says: BLD-1 and its name, then the error and where the fix is taught. */
export function typeFinding(error: TypeError, project: ProjectInfo, base: string): { line: number; title: string; quote: string; evidence: string } {
  return {
    line: error.line,
    title: `${TYPE_CHECK.id} ${TYPE_CHECK.name}`,
    quote: error.quote,
    evidence: `${error.code}: ${error.message} (TypeScript ${project.typescript.version}, ${relative(base, project.config) || project.config}. Fix the types the error names; a cast or a suppression only hides it → ${FIX})`,
  };
}
