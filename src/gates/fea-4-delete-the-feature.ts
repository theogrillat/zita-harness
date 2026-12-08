import { readdir, rm, rmdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { type ImportDeclaration, Node, type SourceFile, SyntaxKind } from "ts-morph";
import { type Code, loadCode } from "../code-scans/code.ts";
import { named, type Found, type Off, type TurnEndCheck } from "../turn-end/findings.ts";
import type { Layout } from "../turn-end/layout.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Toolbox, Where } from "../turn-end/toolbox.ts";
import { typeScriptOff } from "../code-scans/stack.ts";
import { typedProjects } from "../stack.ts";
import { binOf, locateBundled, type BundledTool } from "../tools.ts";
import { TypeCheck } from "../type-check.ts";
import { noRunner, oneAtATime, PUSH, runVitestIn } from "./common.ts";
import { type ScratchTree, withScratchTree } from "./scratch-tree.ts";

type Removal = () => void;

function arrayElement(node: Node, parent: Node): Removal | null {
  return Node.isArrayLiteralExpression(parent) && Node.isExpression(node) ? () => parent.removeElement(node) : null;
}

function jsxChild(node: Node, parent: Node): Removal | null {
  const isElement = Node.isJsxElement(node) || Node.isJsxSelfClosingElement(node);
  const hasJsxParent = Node.isJsxElement(parent) || Node.isJsxFragment(parent);
  return isElement && hasJsxParent ? () => void node.replaceWithText("{null}") : null;
}

function objectProperty(node: Node): Removal | null {
  return Node.isPropertyAssignment(node) || Node.isShorthandPropertyAssignment(node) ? () => node.remove() : null;
}

/** `app.route(path, feature)`: the call goes and what it was called on stays. */
function chainedCall(node: Node, parent: Node): Removal | null {
  if (!Node.isCallExpression(parent) || !parent.getArguments().includes(node)) return null;
  const callee = parent.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) return null;
  const statement = parent.getParent();
  return Node.isExpressionStatement(statement) ? () => statement.remove() : () => void parent.replaceWithText(callee.getExpression().getText());
}

function wholeStatement(node: Node): Removal | null {
  return Node.isExpressionStatement(node) ? () => node.remove() : null;
}

const REMOVABLE = [arrayElement, jsxChild, objectProperty, chainedCall, wholeStatement];

/**
 * The smallest piece of code around a use that can go without leaving a hole:
 * a list entry, a JSX child, an object property, a chained call or a
 * statement. Null when the feature is wired in some other way.
 */
function removalOf(node: Node): Removal | null {
  const parent = node.getParent();
  if (parent === undefined) return null;
  const [removal] = REMOVABLE.map((find) => find(node, parent)).filter((found) => found !== null);
  if (removal !== undefined) return removal;
  return Node.isStatement(node) ? null : removalOf(parent);
}

/** Whether an import brings in one of the feature's files, as the role map places them. */
function isFromFeature(declaration: ImportDeclaration, feature: string, code: Code): boolean {
  const imported = declaration.getModuleSpecifierSourceFile();
  if (imported === undefined) return false;
  const path = code.pathOf(imported);
  return code.layout.plays(path, "feature") && code.layout.placeOf(path).feature === feature;
}

/** Removes one use at a time, since each removal rewrites the file. */
function removeUses(file: SourceFile, names: ReadonlySet<string>): void {
  const [removal] = file
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .filter((identifier) => names.has(identifier.getText()) && identifier.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) === undefined)
    .map((use) => removalOf(use))
    .filter((found) => found !== null);
  if (removal === undefined) return;
  removal();
  removeUses(file, names);
}

function unplugFile(file: SourceFile, feature: string, code: Code): boolean {
  const imports = file.getImportDeclarations().filter((declaration) => isFromFeature(declaration, feature, code));
  if (imports.length === 0) return false;
  const names = new Set(
    imports
      .flatMap((declaration) => [
        declaration.getDefaultImport(),
        declaration.getNamespaceImport(),
        ...declaration.getNamedImports().map((named) => named.getAliasNode() ?? named.getNameNode()),
      ])
      .filter((name) => name !== undefined)
      .map((name) => name.getText()),
  );
  removeUses(file, names);
  for (const declaration of imports) declaration.remove();
  return true;
}

/**
 * Takes a feature out of the registries: its imports, and each line that used
 * them. A use that is not one removable line is left in place, so the build
 * breaks and says where. Returns the registry files it changed.
 */
export function unplugFeature(code: Code, feature: string): SourceFile[] {
  return code.files.filter((registry) => code.layout.plays(code.pathOf(registry), "registry")).filter((registry) => unplugFile(registry, feature, code));
}

/** The files of a feature: those that play the feature role under its name. */
function featureFiles(files: readonly string[], layout: Layout, feature: string): string[] {
  return files.filter((path) => layout.plays(path, "feature") && layout.placeOf(path).feature === feature);
}

/** Removes the folders the deleted files leave empty, up to the copy's base. */
async function removeEmptyFolders(base: string, folders: readonly string[]): Promise<void> {
  for (const folder of [...new Set(folders)].sort((a, b) => b.length - a.length)) {
    for (let dir = join(base, folder); dir !== base && dir.startsWith(base); dir = dirname(dir)) {
      try {
        if ((await readdir(dir)).length > 0) break;
        await rmdir(dir);
      } catch {
        break;
      }
    }
  }
}

/** Rewrites the copy as if the feature had never been added: its registry lines and its folders go. */
async function deleteFeature(tree: ScratchTree, repo: Repo, layout: Layout, tools: Toolbox, feature: string): Promise<void> {
  const code = loadCode(tree.base, repo.files, layout, tools.settings);
  for (const registry of unplugFeature(code, feature)) registry.saveSync();
  const files = featureFiles(repo.files, layout, feature);
  for (const path of files) await rm(join(tree.base, path), { force: true });
  await removeEmptyFolders(tree.base, files.map(dirname));
}

const TYPESCRIPT: BundledTool = { name: "tsc", package: "typescript", bin: "tsc", why: "type-checks a copy with a feature deleted (FEA-4)" };

/** What is left over after a deletion is not an error: the gate asks what breaks. */
const LEFTOVERS_ALLOWED = ["--noUnusedLocals", "false", "--noUnusedParameters", "false"];

/** `path(line,column): error TS1234: message`, as tsc prints it without colours. */
const FILE_ERROR = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/;
const PROJECT_ERROR = /^error (TS\d+): (.*)$/;

/** Reads the errors out of what tsc printed. */
export function readTypeErrors(output: string): string[] {
  return output.split("\n").flatMap((line): string[] => {
    const [, file, lineNumber, code, message] = FILE_ERROR.exec(line) ?? [];
    if (file !== undefined && message !== undefined) return [`${file}:${lineNumber ?? ""} ${message} [${code ?? ""}]`];
    const [, projectCode, projectMessage] = PROJECT_ERROR.exec(line) ?? [];
    return projectMessage === undefined ? [] : [`${projectMessage} [${projectCode ?? ""}]`];
  });
}

/** The configs of the copy a project is built from: those the stack names for it, and the projects they reference, from the copy's base. */
function configsIn(tree: ScratchTree, tools: Toolbox, project: ReturnType<typeof typedProjects>[number]): string[] {
  const types = new TypeCheck({ ...tools.roles, base: tree.base }, [project]);
  try {
    return types.withReferences(types.named).map((config) => relative(tree.base, config));
  } finally {
    types.dispose();
  }
}

/**
 * Type-checks, in the copy, every compiler config `.zita/stack.json` names
 * (`typeConfig`) and the projects they reference, each with its project's own
 * compiler (`types.compiler`), else zita's.
 */
async function typeErrors(tree: ScratchTree, tools: Toolbox): Promise<string[]> {
  const own = await locateBundled(TYPESCRIPT, tools.packageRoot);
  const errors: string[] = [];
  const checked = new Set<string>();
  for (const project of typedProjects(tools.stack, tools.roles)) {
    const projectTsc = project.compiler === null ? null : await binOf(join(tree.base, project.compiler), TYPESCRIPT.bin);
    const tsc = projectTsc ?? own;
    if (tsc === null) throw new Error("no TypeScript compiler found: zita's own is missing from its dependencies. Reinstall zita");
    for (const config of configsIn(tree, tools, project).filter((each) => !checked.has(each))) {
      checked.add(config);
      const run = await tools.progress.step(`tsc, ${config}`, () =>
        tools.exec(process.execPath, [tsc, "--noEmit", "--pretty", "false", "--project", config, ...LEFTOVERS_ALLOWED], tree.base),
      );
      if (run.error !== undefined) throw new Error(`tsc did not start: ${run.error}`);
      errors.push(...readTypeErrors(run.stdout));
    }
  }
  return errors;
}

/** Off when the stack names no TypeScript project: with nothing to type-check, deleting a feature would prove nothing. Else off without the runner. */
async function unavailable(where: Where): Promise<Off | null> {
  const off = typeScriptOff(where.stack, where.roles);
  if (off !== null) return { tag: off, reason: `this check type-checks a copy of the repo with the feature deleted, and .zita/stack.json names no TypeScript project to check: ${off}` };
  return noRunner(where);
}

/** What stops working once the feature is gone, in a few words. Null when nothing does. */
async function breakage(tree: ScratchTree, repo: Repo, layout: Layout, tools: Toolbox, feature: string): Promise<string | null> {
  await tools.progress.step(`FEA-4 deleting feature ${feature}`, () => deleteFeature(tree, repo, layout, tools, feature));
  const [firstError, ...otherErrors] = await typeErrors(tree, tools);
  if (firstError !== undefined) return `${String(otherErrors.length + 1)} type errors, the first: ${firstError}`;
  const removed = new Set(featureFiles(repo.files, layout, feature));
  const tests = repo.files.filter((path) => layout.plays(path, "test") && !removed.has(path));
  if (tests.length === 0) return null;
  const outcomes = await runVitestIn(tree, tools, ["run", ...tests], `tests-without-${feature}`, repo.files);
  const [firstTest, ...otherTests] = outcomes.filter((test) => test.status === "failed");
  return firstTest === undefined ? null : `${String(otherTests.length + 1)} tests fail, the first: ${firstTest.name}${firstTest.file === null ? "" : ` (${firstTest.file})`}`;
}

/**
 * FEA-4: a feature must be removable. Delete its folders and its registry
 * lines, as the role map places them, and everything else still type-checks
 * and passes its tests. This tries it, on a copy, for each feature the change
 * touched.
 */
export const deleteTheFeatureCheck: TurnEndCheck = {
  id: "FEA-4",
  roles: ["feature", "registry"],
  stages: PUSH,
  unavailable,
  async run(repo, layout, tools) {
    const present = new Set(layout.featureNames(repo.files));
    const touched = layout.featureNames(repo.changedFiles.map((file) => file.path)).filter((feature) => present.has(feature));
    const found: Found[] = [];
    for (const feature of touched) {
      const broken = await oneAtATime(tools, `FEA-4 on feature ${feature}`, () => withScratchTree(tools, (tree) => breakage(tree, repo, layout, tools, feature), `FEA-4 on feature ${feature}`));
      if (broken !== null)
        found.push({
          subject: named(feature),
          message: `deleting feature "${feature}" (its folders and its registry lines) breaks the rest: ${broken}. Code outside the feature depends on it, or it is wired in with more than one removable line per registry`,
          fix: "feature-slices › Wired in one place",
        });
    }
    return found;
  },
};
