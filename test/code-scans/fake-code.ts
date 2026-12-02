/**
 * Check seam for the code scans: fake code, parsed in memory and placed
 * through pigen's role map. These carry pigen's scan tests.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Project, ts } from "ts-morph";
import { type Code, codeOf, isJudged } from "../../src/code-scans/code.ts";
import { isJudgedPython, isPythonSource } from "../../src/code-scans/python.ts";
import { withStack } from "../../src/code-scans/stack.ts";
import type { RoleMap } from "../../src/roles.ts";
import { parseStack } from "../../src/stack.ts";
import { readPython } from "../../src/code-scans/read-python.ts";
import { ConfigSchema, codeSettings, type CodeSettings } from "../../src/config.ts";
import type { Layout } from "../../src/turn-end/layout.ts";
import { pigen } from "../turn-end/fake-repo.ts";

const REPO_ROOT = "/repo";

/** pigen's library names, from the fixture `zita.json`. */
export function pigenSettings(): CodeSettings {
  const text = readFileSync(join(import.meta.dirname, "..", "fixtures", "pigen", ".zita", "zita.json"), "utf8");
  return codeSettings(ConfigSchema.parse(JSON.parse(text)));
}

/** The Python fixture's `.zita/stack.json`: a project `api` in Python, and how its tests are written. */
export const PYTHON_STACK = readFileSync(join(import.meta.dirname, "..", "fixtures", "python", ".zita", "stack.json"), "utf8");

/** Code settings with the Python fixture's stack, read against `roles`. */
export function pythonSettings(roles: RoleMap): CodeSettings {
  return withStack(codeSettings(null), parseStack(PYTHON_STACK, roles), roles);
}

/**
 * pigen's import aliases, which its tsconfig files declare: `@/x` is the
 * importing app's `src/x`, `@pigen/<package>/<path>` a workspace package's
 * `src/<path>`. Test code only: zita reads these from the repo's own configs.
 */
function pigenAlias(moduleName: string, containingFile: string): string {
  const app = /^(.*\/apps\/[^/]+\/src)\//.exec(containingFile)?.[1];
  if (moduleName.startsWith("@/") && app !== undefined) return `${app}/${moduleName.slice(2)}`;
  const workspace = /^@pigen\/([^/]+)(?:\/(.+))?$/.exec(moduleName);
  return workspace === null ? moduleName : `${REPO_ROOT}/packages/${workspace[1] ?? ""}/src/${workspace[2] ?? "index"}`;
}

/**
 * One in-memory program for all the tests of a file. Building a program parses
 * the TypeScript library files, which takes far longer than a test should, so
 * they are parsed once and only the fixture files are swapped.
 */
const shared: { project: Project | null } = { project: null };

function project(): Project {
  shared.project ??= new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2024,
      lib: ["lib.es2024.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX,
      strict: true,
      noEmit: true,
      types: [],
    },
    resolutionHost: (host, getCompilerOptions) => ({
      resolveModuleNames: (moduleNames, containingFile) =>
        moduleNames.map((moduleName) => ts.resolveModuleName(pigenAlias(moduleName, containingFile), containingFile, getCompilerOptions(), host).resolvedModule),
    }),
  });
  return shared.project;
}

/**
 * Code for tests: the given files, by base-relative path, parsed in memory and
 * read through `layout`. A `.py` file that plays a role in a Python project of
 * `settings.python` (from a stack) is read as Python.
 */
export function fakeCode(files: Readonly<Record<string, string>>, settings: CodeSettings = pigenSettings(), layout: Layout = pigen()): Code {
  const program = project();
  for (const previous of program.getSourceFiles()) program.removeSourceFile(previous);
  const entries = Object.entries(files);
  for (const [path, content] of entries.filter(([path]) => !isPythonSource(path))) program.createSourceFile(`${REPO_ROOT}/${path}`, content);
  const judged = program.getSourceFiles().filter((file) => isJudged(layout, file.getFilePath().slice(REPO_ROOT.length + 1)));
  const { python: stack } = settings;
  const python =
    stack === undefined ? [] : entries.filter(([path]) => isJudgedPython(layout, stack, path)).map(([path, content]) => readPython(path, content, stack.idioms));
  return codeOf(judged, REPO_ROOT, layout, settings, python);
}
