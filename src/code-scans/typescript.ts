/**
 * Which code is TypeScript, and the compiler settings it is built with.
 *
 * A role-map project is TypeScript when `.zita/stack.json` says so
 * (`projects.<project>.language`) and names the compiler config to read it
 * with (`projects.<project>.typeConfig`). Nothing is guessed from the files.
 * A file is read with the settings of its own TypeScript project: the first
 * config its role-map project names that includes it, or a project that one
 * references.
 */
import { existsSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { ts } from "ts-morph";
import type { CodeSettings } from "../config.ts";
import type { RoleMap } from "../roles.ts";
import { typeConfigsFor, typedProjects, type Stack, type TypedProject } from "../stack.ts";
import type { Layout } from "../turn-end/layout.ts";

/** Whether the code scans parse `path`: TypeScript source, not a declaration file. */
export function isTypeScriptSource(path: string): boolean {
  return /\.(ts|tsx|mts|cts)$/.test(path) && !/\.d\.[mc]?ts$/.test(path);
}

/** The code settings with the stack's TypeScript projects, when it names any. */
export function withTypeScript(settings: CodeSettings, stack: Stack, roles: RoleMap): CodeSettings {
  const typescript = typedProjects(stack, roles);
  return typescript.length === 0 ? settings : { ...settings, typescript };
}

/** The role-map projects the stack says are TypeScript, with the configs it names. */
export function typeScriptProjects(settings: CodeSettings): readonly TypedProject[] {
  return settings.typescript ?? [];
}

/** The role-map projects that are not read as TypeScript: the stack gives them no `language: "typescript"`, or no `typeConfig`. */
export function projectsNotTypeScript(map: RoleMap, settings: CodeSettings): string[] {
  const typed = new Set(typeScriptProjects(settings).map((project) => project.name));
  return map.projects.filter((project) => !typed.has(project.name)).map((project) => project.name);
}

/** A TypeScript project as the scans read it: its config and the settings it builds with. */
export interface TypeScriptProject {
  config: string;
  options: ts.CompilerOptions;
}

interface ReadConfig {
  parsed: ts.ParsedCommandLine;
  members: ReadonlySet<string>;
}

/**
 * Finds the TypeScript project of each file under `base`, among the configs
 * the stack names for the file's role-map project, reading each config once.
 */
export class TypeScriptProjects {
  private readonly configs = new Map<string, ReadConfig | null>();
  private readonly holders = new Map<string, TypeScriptProject | null>();
  private readonly base: string;
  private readonly typed: readonly TypedProject[];
  private readonly layout: Layout;

  constructor(base: string, typed: readonly TypedProject[], layout: Layout) {
    this.base = base;
    this.typed = typed;
    this.layout = layout;
  }

  /** The configs `file` may be read with, in the order they are tried: those of its role-map project. */
  private candidates(file: string): string[] {
    const path = relative(this.base, file).split(sep).join("/");
    return typeConfigsFor(this.typed, this.layout.placeOf(path).project).map((config) => resolve(this.base, config));
  }

  private read(config: string): ReadConfig | null {
    if (this.configs.has(config)) return this.configs.get(config) ?? null;
    let parsed: ts.ParsedCommandLine | undefined;
    try {
      parsed = ts.getParsedCommandLineOfConfigFile(config, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined });
    } catch {
      parsed = undefined;
    }
    const entry = parsed === undefined ? null : { parsed, members: new Set(parsed.fileNames.map((name) => resolve(name))) };
    this.configs.set(config, entry);
    return entry;
  }

  /** `config` itself when it includes `file`, else the first project it references that does, at any depth. */
  private holder(config: string, file: string, seen: Set<string>): TypeScriptProject | null {
    if (seen.has(config)) return null;
    seen.add(config);
    const entry = this.read(config);
    if (entry === null) return null;
    if (entry.members.has(file)) return { config, options: entry.parsed.options };
    for (const reference of entry.parsed.projectReferences ?? []) {
      const target = resolve(ts.resolveProjectReferencePath(reference));
      const found = existsSync(target) ? this.holder(target, file, seen) : null;
      if (found !== null) return found;
    }
    return null;
  }

  /** The project that builds `file` (absolute), or null when no config named for it includes it. */
  projectOf(file: string): TypeScriptProject | null {
    const target = resolve(file);
    if (!this.holders.has(target)) {
      const seen = new Set<string>();
      let found: TypeScriptProject | null = null;
      for (const config of this.candidates(target)) {
        found = this.holder(config, target, seen);
        if (found !== null) break;
      }
      this.holders.set(target, found);
    }
    return this.holders.get(target) ?? null;
  }

  /** The settings that resolve `file`'s imports: its project's, else those of the first config named for it that can be read. */
  optionsNear(file: string): ts.CompilerOptions | null {
    const own = this.projectOf(file);
    if (own !== null) return own.options;
    for (const config of this.candidates(resolve(file))) {
      const entry = this.read(config);
      if (entry !== null) return entry.parsed.options;
    }
    return null;
  }
}

/**
 * Settings that only say where files are, where output goes, or which ambient
 * packages to load (the scans read no outside package but the typed ones).
 * Two projects that differ only in these type the same code the same way, so
 * they share one program; each file's imports are still resolved with its own
 * project's settings.
 */
const NOT_TYPING = new Set([
  "baseUrl",
  "paths",
  "pathsBasePath",
  "configFilePath",
  "rootDir",
  "rootDirs",
  "outDir",
  "outFile",
  "declarationDir",
  "tsBuildInfoFile",
  "composite",
  "incremental",
  "noEmit",
  "emitDeclarationOnly",
  "declaration",
  "declarationMap",
  "sourceMap",
  "inlineSourceMap",
  "types",
  "typeRoots",
]);

/** The settings that type the code, as one comparable value. */
export function typingKey(options: ts.CompilerOptions): string {
  const kept = Object.entries(options)
    .filter(([key]) => !NOT_TYPING.has(key))
    .toSorted(([first], [second]) => first.localeCompare(second));
  return JSON.stringify(kept);
}
