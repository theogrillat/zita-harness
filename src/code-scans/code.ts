/**
 * The repo's code, parsed into typed programs the code scans read, and into
 * the language-neutral model (`model.ts`) the ported scans read.
 *
 * The scans judge the TypeScript files that play a role in the role map, and
 * the Python files that do, each under a project `.zita/stack.json` gives that
 * language. Python is read into the model only: it has no typed program. Each
 * TypeScript file is typed with the settings of its own TypeScript project,
 * among the configs the stack names (`typeConfig`). Projects that
 * type code the same way share one program, so a scan follows a call or a type
 * from any of their files to any other. A name is matched across programs by
 * where it is declared.
 */
import { readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { Node, Project, type SourceFile, type Symbol as MorphSymbol, SyntaxKind, ts } from "ts-morph";
import type { CodeSettings } from "../config.ts";
import { flaggedCode, type Found, type Subject } from "../turn-end/findings.ts";
import type { Layout } from "../turn-end/layout.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Role } from "../roles.ts";
import type { Thresholds } from "../thresholds.ts";
import type { ModelFile } from "./model.ts";
import { isJudgedPython } from "./python.ts";
import { readPython } from "./read-python.ts";
import { readTypeScript } from "./read-typescript.ts";
import { isTypeScriptSource, TypeScriptProjects, typeScriptProjects, typingKey } from "./typescript.ts";

/** The parsed code a scan reads. Paths are relative to the role map's base. */
export interface Code {
  /** Every TypeScript file the scans judge, tests included, each once. */
  readonly files: readonly SourceFile[];
  /** Every file the scans judge, TypeScript and Python, in the language-neutral model. */
  readonly model: readonly ModelFile[];
  readonly layout: Layout;
  readonly settings: CodeSettings;
  /** The base-relative path of the file a node sits in. */
  pathOf(node: Node): string;
  /** Every place the judged code names a declaration, given the name where it is declared. */
  usesOf(declaredName: Node): Node[];
  /** Whether two symbols stand for the same declaration, in one program or two. */
  same(first: MorphSymbol | undefined, second: MorphSymbol | undefined): boolean;
}

/** A check that reads the parsed code, and the change to know what is new. */
export interface CodeScan {
  /** The check ID it enforces. It runs only when the repo marks this ID `applied`. */
  id: string;
  /** The roles it cannot work without. When a project maps none of one, the scan is off: "role not mapped". */
  roles: readonly Role[];
  /** Whether its findings block, before the repo's override. */
  blocking: boolean;
  /** `limits` holds the numbers it judges by: it keeps none of its own. */
  run(code: Code, repo: Repo, limits: Thresholds): Found[];
}

/**
 * Whether the scans judge `path` as TypeScript: TypeScript source that plays a
 * role. A file on the role map's list of paths no check reads, such as a
 * generated one, plays no role.
 */
export function isJudged(layout: Layout, path: string): boolean {
  return isTypeScriptSource(path) && layout.playsAnyRole(path);
}

/** The declaration a symbol stands for, as one value that holds across programs. */
export function keyOf(symbol: MorphSymbol | undefined): string | undefined {
  const declaration = symbol?.getDeclarations()[0];
  return declaration === undefined ? undefined : `${declaration.getSourceFile().getFilePath()}:${String(declaration.getStart())}`;
}

/**
 * The identifiers under each node asked about, by text: built once per node,
 * as scans ask about the same function for each of its names. Keyed by the
 * node, so it goes with its program, and each turn end loads a new one.
 */
const namesUnder = new WeakMap<Node, Map<string, Node[]>>();

/** Every identifier written as `text` under `scope`, `scope` itself included. */
export function namesWithin(scope: Node, text: string): readonly Node[] {
  let byText = namesUnder.get(scope);
  if (byText === undefined) {
    byText = new Map();
    const identifiers = Node.isIdentifier(scope) ? [scope] : scope.getDescendantsOfKind(SyntaxKind.Identifier);
    for (const identifier of identifiers) {
      const named = byText.get(identifier.getText());
      if (named === undefined) byText.set(identifier.getText(), [identifier]);
      else named.push(identifier);
    }
    namesUnder.set(scope, byText);
  }
  return byText.get(text) ?? [];
}

/** The symbol a name stands for, followed through an import to what it imports. */
function symbolOf(name: Node): MorphSymbol | undefined {
  const symbol = name.getSymbol();
  return symbol?.getAliasedSymbol() ?? symbol;
}

function sameSymbol(first: MorphSymbol | undefined, second: MorphSymbol | undefined): boolean {
  if (first === undefined || second === undefined) return false;
  if (first === second) return true;
  const key = keyOf(first);
  return key !== undefined && key === keyOf(second);
}

/**
 * Wraps the judged files of one or more programs whose paths sit under `base`,
 * and the judged Python files, already read into the model.
 */
export function codeOf(files: readonly SourceFile[], base: string, layout: Layout, settings: CodeSettings, python: readonly ModelFile[] = []): Code {
  const pathOf = (node: Node): string => relative(base, node.getSourceFile().getFilePath()).split(sep).join("/");
  // Names are looked up by text first, which is cheap, and only the matches
  // are resolved by the type checker.
  const byText = new Map<string, Node[]>();
  const namesWritten = (text: string): Node[] => {
    if (byText.size === 0) {
      for (const identifier of files.flatMap((file) => file.getDescendantsOfKind(SyntaxKind.Identifier))) {
        const text = identifier.getText();
        const named = byText.get(text);
        if (named === undefined) byText.set(text, [identifier]);
        else named.push(identifier);
      }
    }
    return byText.get(text) ?? [];
  };
  // Read into the model once, the first time a scan asks for it.
  let model: readonly ModelFile[] | null = null;
  const matchCalls = new Set(settings.matchCalls);
  return {
    files,
    get model() {
      model ??= [...files.map((file) => readTypeScript(file, pathOf(file), matchCalls)), ...python];
      return model;
    },
    layout,
    settings,
    pathOf,
    same: sameSymbol,
    usesOf(declaredName) {
      const declared = symbolOf(declaredName);
      // A parameter is named only inside its function: no need to look at the rest of the code.
      const parameter = declaredName.getParent();
      const candidates = Node.isParameterDeclaration(parameter)
        ? namesWithin(parameter.getParentOrThrow(), declaredName.getText())
        : namesWritten(declaredName.getText());
      return declared === undefined
        ? []
        : candidates.filter(
            (name) =>
              name !== declaredName &&
              !Node.isImportSpecifier(name.getParent()) &&
              !Node.isExportSpecifier(name.getParent()) &&
              sameSymbol(symbolOf(name), declared),
          );
    },
  };
}

/**
 * Where an import is followed: to the repo's own files, and to the packages
 * whose types the repo names. Anything else is left unread: the scans judge
 * the repo's code, and parsing every dependency's types would cost seconds on
 * each run. The repo's own files are those under `base` and outside
 * `installed`, the folders the stack says packages are installed in (from
 * `base`): no folder is known by its name. While no project says where its
 * packages are installed (`installed` is null), a package of the repo linked
 * into such a folder cannot be told from an outside one, so no import the
 * compiler finds through a package folder is followed.
 */
function resolverFor(base: string, projects: TypeScriptProjects, typedPackages: ReadonlySet<string>, installed: readonly string[] | null) {
  const folders = installed?.map((folder) => folder.split("/").join(sep)) ?? null;
  const own = (resolved: ts.ResolvedModuleFull) => {
    const path = relative(base, resolved.resolvedFileName);
    if (path === "" || path.startsWith("..")) return false;
    if (folders === null) return resolved.isExternalLibraryImport !== true;
    return !folders.some((folder) => path === folder || path.startsWith(`${folder}${sep}`));
  };
  return (moduleResolutionHost: ts.ModuleResolutionHost, getCompilerOptions: () => ts.CompilerOptions) => ({
    resolveModuleNames: (moduleNames: string[], containingFile: string) =>
      moduleNames.map((moduleName) => {
        const options = projects.optionsNear(containingFile) ?? getCompilerOptions();
        const resolved = ts.resolveModuleName(moduleName, containingFile, options, moduleResolutionHost).resolvedModule;
        if (resolved === undefined) return undefined;
        // A relative import is followed wherever it sits: inside a typed package, its files import each other.
        if (typedPackages.has(moduleName) || moduleName.startsWith(".")) return resolved;
        return own(resolved) ? { ...resolved, isExternalLibraryImport: false } : undefined;
      }),
  });
}

/** One program for files that are typed the same way. */
function programFor(options: ts.CompilerOptions, resolver: ReturnType<typeof resolverFor>): Project {
  return new Project({
    skipAddingFilesFromTsConfig: true,
    // No ambient packages: they are someone else's code too.
    compilerOptions: { ...options, noEmit: true, types: [] },
    resolutionHost: resolver,
  });
}

/** The typed packages the code imports that do not resolve to a file. */
function missingTypedPackages(project: Project, typedPackages: ReadonlySet<string>): string[] {
  return project
    .getSourceFiles()
    .flatMap((file) => file.getImportDeclarations())
    .filter((declaration) => typedPackages.has(declaration.getModuleSpecifierValue()) && declaration.getModuleSpecifierSourceFile() === undefined)
    .map((declaration) => declaration.getModuleSpecifierValue());
}

/**
 * Parses the judged files of `paths` (relative to `base`) from disk, each with
 * its own TypeScript project's settings. A file that no config the stack names
 * for its role-map project includes is not TypeScript to the scans and is left
 * out.
 */
export function loadCode(base: string, paths: readonly string[], layout: Layout, settings: CodeSettings): Code {
  const root = realpathSync(base);
  const projects = new TypeScriptProjects(root, typeScriptProjects(settings), layout);
  const typedPackages = new Set(settings.typedPackages);
  const resolver = resolverFor(root, projects, typedPackages, settings.installed ?? null);
  const programs = new Map<string, { project: Project; files: string[] }>();
  for (const path of paths.filter((file) => isJudged(layout, file))) {
    const file = resolve(join(root, path));
    const project = projects.projectOf(file);
    if (project === null) continue;
    const key = typingKey(project.options);
    const program = programs.get(key) ?? { project: programFor(project.options, resolver), files: [] };
    program.files.push(file);
    programs.set(key, program);
  }
  const files = [...programs.values()].flatMap(({ project, files: own }) => own.map((file) => project.addSourceFileAtPath(file)));
  const missing = [...new Set([...programs.values()].flatMap(({ project }) => missingTypedPackages(project, typedPackages)))].sort();
  if (missing.length > 0) {
    // Without their types every value they build is `any`, and the scans
    // would report what the compiler checks. Better to stop and say why.
    throw new Error(`${missing.join(", ")} cannot be found: the dependencies of this checkout are not installed or out of date. Install them`);
  }
  // Python is read only where `.zita/stack.json` names a Python project.
  const { python: stackPython } = settings;
  const python =
    stackPython === undefined
      ? []
      : paths.filter((path) => isJudgedPython(layout, stackPython, path)).map((path) => readPython(path, readFileSync(join(root, path), "utf8"), stackPython.idioms));
  return codeOf(files, root, layout, settings, python);
}

/** A throwaway in-memory program, for code that is not on disk, such as a file at the base commit. */
export function scratchProgram(): Project {
  return new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { target: ts.ScriptTarget.ES2024, strict: true, noEmit: true, types: [] },
  });
}

/** The files a design scan judges: the judged code, without the tests. */
export function productionFiles(code: Code): SourceFile[] {
  return code.files.filter((file) => !code.layout.plays(code.pathOf(file), "test"));
}

/** The test files among the judged code. */
export function testFiles(code: Code): SourceFile[] {
  return code.files.filter((file) => code.layout.plays(code.pathOf(file), "test"));
}

/** Core and platform: the code every feature builds on. */
export function isShared(code: Code, path: string): boolean {
  return code.layout.plays(path, "core") || code.layout.plays(path, "platform");
}

/**
 * The code a finding on `node` flags: the whole line it starts on. The line,
 * not the node, so a parameter is told apart by the function it is in, and an
 * edit inside a large class or function does not make the old finding new.
 */
export function flaggedCodeOf(node: Node): Subject {
  return flaggedCode(lineOf(node));
}

/** The whole line a node starts on. */
export function lineOf(node: Node): string {
  return node.getSourceFile().getFullText().split("\n")[node.getStartLineNumber() - 1] ?? "";
}

/** A finding placed on a node. Its subject is the node's flagged code unless the finding gives its own, such as a measure. */
export function findingAt(code: Code, node: Node, finding: Omit<Found, "file" | "line" | "subject"> & { subject?: Subject }): Found {
  return { subject: flaggedCodeOf(node), ...finding, file: code.pathOf(node), line: node.getStartLineNumber() };
}
