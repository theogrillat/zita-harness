/**
 * The per-edit type check (BLD-1): the type errors in the file an edit touched.
 *
 * A TypeScript project is the nearest `tsconfig.json` above the file that
 * includes it, following its project references. Each project is checked with
 * its own compiler settings and, when the project has it installed, its own
 * TypeScript; zita's bundled one is the fallback. The project's typed program
 * is loaded on the first edit in it and kept for the session, so a later check
 * only rereads what changed. A file that no project includes is skipped.
 */
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import type * as TS from "typescript";
import { findCheck, type CheckDefinition } from "./checks.ts";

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

/** Which TypeScript checks a project. */
export interface TypeScriptOrigin {
  version: string;
  /** The folder the `typescript` package was loaded from. */
  path: string;
  /** `project` when resolved from the project's own dependencies, `zita` for zita's bundled one. */
  from: "project" | "zita";
}

interface Loaded {
  ts: TypeScript;
  origin: TypeScriptOrigin;
  /** Shared by the projects on the same TypeScript, so they hold one copy of the library files. */
  registry: TS.DocumentRegistry;
}

/** Each TypeScript loaded in this process, by where it came from and its entry file. */
const modules = new Map<string, Loaded>();

function load(entry: string, from: TypeScriptOrigin["from"]): Loaded | null {
  const known = modules.get(`${from}:${entry}`);
  if (known !== undefined) return known;
  try {
    const ts = createRequire(import.meta.url)(entry) as TypeScript;
    if (typeof ts.createLanguageService !== "function" || typeof ts.version !== "string") return null;
    let path = dirname(entry);
    while (!existsSync(join(path, "package.json")) && dirname(path) !== path) path = dirname(path);
    const loaded = { ts, origin: { version: ts.version, path, from }, registry: ts.createDocumentRegistry() };
    modules.set(`${from}:${entry}`, loaded);
    return loaded;
  } catch {
    return null;
  }
}

/** The TypeScript for a project in `dir`: the project's own when it resolves from there, else zita's. */
export function typeScriptFor(dir: string): Loaded {
  try {
    const entry = createRequire(join(dir, "package.json")).resolve("typescript");
    const own = load(entry, "project");
    if (own !== null) return own;
  } catch {
    // The project has no TypeScript of its own.
  }
  return load(createRequire(import.meta.url).resolve("typescript"), "zita")!;
}

/** How `/zita status` names a TypeScript. */
export function describeOrigin(origin: TypeScriptOrigin): string {
  return `TypeScript ${origin.version} (${origin.from === "project" ? "the project's" : "zita's own: the project has none"}, ${origin.path})`;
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
  /** The project's `tsconfig.json`. */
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
 * The session's TypeScript projects under `base`. Each is loaded on the first
 * check of a file in it and kept until `dispose`.
 */
export class TypeCheck {
  private readonly projects = new Map<string, Project>();
  private readonly configs = new Map<string, TS.ParsedCommandLine | null>();
  /** The files each read config includes, resolved. */
  private readonly members = new Map<string, ReadonlySet<string>>();

  private readonly base: string;

  constructor(base: string) {
    this.base = base;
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

  /**
   * The type errors in `file` (absolute) when its text is `source`. `null`
   * when the file is not TypeScript or no project under the base includes it.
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
   * The `tsconfig.json` of the project holding `file` (absolute): the one the
   * per-edit check would use. For a file that no longer exists, the nearest
   * `tsconfig.json` above it under the base. `null` when there is none.
   */
  projectOf(file: string): string | null {
    if (!this.inside(file)) return null;
    if (existsSync(file)) return isTypeScriptFile(file) ? this.configFor(file) : null;
    return this.configsAbove(file)[0] ?? null;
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
    const files = project.current.parsed.fileNames
      .map((name) => resolve(name))
      .filter((file) => isTypeScriptFile(file) && this.inside(file))
      .map((file) => ({ file, errors: errorsIn(project, file, project.loaded.ts.sys.readFile(file) ?? "") }))
      .filter(({ errors }) => errors.length > 0);
    project.info.checks += 1;
    project.info.lastCheckMs = performance.now() - started;
    return { project: { ...project.info }, files };
  }

  private inside(file: string): boolean {
    const path = relative(this.base, file);
    return path !== "" && !path.startsWith(`..${sep}`) && path !== ".." && !path.split(sep).includes(".zita");
  }

  /** The tsconfig, read with the TypeScript of its folder; `null` when it cannot be read. `fresh` reads it again. */
  private parse(config: string, fresh: boolean): TS.ParsedCommandLine | null {
    if (!fresh && this.configs.has(config)) return this.configs.get(config)!;
    const { ts } = this.projects.get(config)?.loaded ?? typeScriptFor(dirname(config));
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

  /** Whether `config`, read fresh once when it does not, includes `file`. */
  private includes(config: string, file: string): boolean {
    const target = resolve(file);
    if (this.parse(config, false) === null) return false;
    if (this.members.get(config)!.has(target)) return true;
    this.parse(config, true);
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

  /** The projects a read config references, resolved, that exist. */
  private references(config: string): string[] {
    const parsed = this.configs.get(config);
    const ts = this.projects.get(config)?.loaded.ts ?? typeScriptFor(dirname(config)).ts;
    return (parsed?.projectReferences ?? []).map((reference) => resolve(ts.resolveProjectReferencePath(reference))).filter((target) => existsSync(target));
  }

  /** Every `tsconfig.json` in the folders from `file`'s up to the base, nearest first. */
  private configsAbove(file: string): string[] {
    const found: string[] = [];
    let dir = dirname(file);
    for (;;) {
      const config = join(dir, "tsconfig.json");
      if (existsSync(config)) found.push(config);
      if (dir === this.base || dirname(dir) === dir || relative(this.base, dir).startsWith("..")) return found;
      dir = dirname(dir);
    }
  }

  /** The nearest `tsconfig.json` above `file`, up to the base, that includes it or references a project that does. */
  private configFor(file: string): string | null {
    const seen = new Set<string>();
    for (const config of this.configsAbove(file)) {
      const found = this.holder(config, file, seen);
      if (found !== null) return found;
    }
    return null;
  }

  private open(config: string): Project | null {
    const parsed = this.parse(config, false);
    if (parsed === null) return null;
    const started = performance.now();
    const loaded = typeScriptFor(dirname(config));
    const { ts } = loaded;
    const overlay = new Map<string, { text: string; version: string }>();
    /** The config as last read: a new file it includes joins the program. */
    const current = { parsed };
    // `useSourceOfProjectReferenceRedirect` is a host method TypeScript reads but does not publish.
    const host: TS.LanguageServiceHost & { useSourceOfProjectReferenceRedirect(): boolean } = {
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
