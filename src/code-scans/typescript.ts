/**
 * Which code is TypeScript, and the compiler settings it is built with.
 *
 * A role-map project is TypeScript when a `tsconfig.json` sits at its root or
 * in a folder above it, up to the folder holding `.zita/`. A file is read with
 * the settings of its own TypeScript project: the nearest `tsconfig.json`
 * above it that includes it, or a project that one references.
 */
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { ts } from "ts-morph";
import type { RoleMap } from "../roles.ts";

const CONFIG = "tsconfig.json";

/** Whether the code scans parse `path`: TypeScript source, not a declaration file. */
export function isTypeScriptSource(path: string): boolean {
  return /\.(ts|tsx|mts|cts)$/.test(path) && !/\.d\.[mc]?ts$/.test(path);
}

function isInside(base: string, dir: string): boolean {
  const path = relative(base, dir);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== "..");
}

/** The folders from `dir` up to `base`, nearest first. Empty when `dir` is outside `base`. */
function foldersUpTo(base: string, dir: string): string[] {
  const folders: string[] = [];
  for (let at = dir; isInside(base, at); at = dirname(at)) {
    folders.push(at);
    if (at === base || dirname(at) === at) break;
  }
  return folders;
}

/** The role-map projects that are not TypeScript: no `tsconfig.json` from their root up to the map's base. */
export function projectsNotTypeScript(map: RoleMap): string[] {
  return map.projects
    .filter((project) => !foldersUpTo(map.base, resolve(map.base, project.root)).some((dir) => existsSync(join(dir, CONFIG))))
    .map((project) => project.name);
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

/** Finds the TypeScript project of each file under `base`, reading each config once. */
export class TypeScriptProjects {
  private readonly configs = new Map<string, ReadConfig | null>();
  private readonly holders = new Map<string, TypeScriptProject | null>();
  private readonly base: string;

  constructor(base: string) {
    this.base = base;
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

  /** The project that builds `file` (absolute), or null when no config under the base includes it. */
  projectOf(file: string): TypeScriptProject | null {
    const target = resolve(file);
    if (!this.holders.has(target)) {
      const seen = new Set<string>();
      let found: TypeScriptProject | null = null;
      for (const dir of foldersUpTo(this.base, dirname(target))) {
        const config = join(dir, CONFIG);
        found = existsSync(config) ? this.holder(config, target, seen) : null;
        if (found !== null) break;
      }
      this.holders.set(target, found);
    }
    return this.holders.get(target) ?? null;
  }

  /** The settings that resolve `file`'s imports: its project's, else its nearest config's. */
  optionsNear(file: string): ts.CompilerOptions | null {
    const own = this.projectOf(file);
    if (own !== null) return own.options;
    for (const dir of foldersUpTo(this.base, dirname(resolve(file)))) {
      const config = join(dir, CONFIG);
      if (existsSync(config)) return this.read(config)?.parsed.options ?? null;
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
