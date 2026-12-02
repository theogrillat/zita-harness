import { Node, type SourceFile } from "ts-morph";
import { productionFiles } from "../../code-scans/code.ts";
import { excerpt } from "../evidence.ts";
import type { Candidate, JudgedCheck } from "../judge.ts";
import { named } from "../../turn-end/findings.ts";

/** The files a file imports from, each with the names it imports. Type-only imports are left out. */
function importsOf(file: SourceFile): Map<SourceFile, Set<string>> {
  const imports = new Map<SourceFile, Set<string>>();
  for (const declaration of file.getImportDeclarations()) {
    const target = declaration.getModuleSpecifierSourceFile();
    if (target === undefined || declaration.isTypeOnly()) continue;
    const names = [
      declaration.getDefaultImport()?.getText(),
      ...declaration.getNamedImports().map((named) => named.getAliasNode()?.getText() ?? named.getName()),
    ].filter((name) => name !== undefined);
    imports.set(target, new Set([...(imports.get(target) ?? []), ...names]));
  }
  return imports;
}

/** The name at the start of what a call is made on: `store` in `store.items.add()`. */
function rootOf(callee: Node): string {
  return Node.isPropertyAccessExpression(callee) ? rootOf(callee.getExpression()) : callee.getText();
}

/** The exported functions of a file, whether declared or assigned. */
function exportedFunctions(file: SourceFile): Node[] {
  return [...file.getExportedDeclarations().values()].flat().filter((node) => {
    const value = Node.isVariableDeclaration(node) ? node.getInitializer() : node;
    return value !== undefined && (Node.isFunctionDeclaration(value) || Node.isArrowFunction(value) || Node.isFunctionExpression(value));
  });
}

/** True when at least `share` of a file's exported functions call something imported under these names. */
function mostlyCalls(file: SourceFile, names: ReadonlySet<string>, share: number): boolean {
  const exported = exportedFunctions(file);
  const calling = exported.filter((fn) =>
    fn
      .getDescendants()
      .filter(Node.isCallExpression)
      .some((call) => names.has(rootOf(call.getExpression()))),
  );
  return exported.length > 0 && calling.length >= exported.length * share;
}

/**
 * DES-13: a file the change adds whose functions mostly call into a module
 * that other code still imports directly. Whether it is a second path beside
 * the old one, or something new built on it, is for the judge.
 */
export const replaceDontLayerCheck: JudgedCheck = {
  id: "DES-13",
  roles: [],
  candidates(code, repo, limits) {
    const added = new Set(repo.changedFiles.filter((file) => file.kind === "added").map((file) => file.path));
    const production = productionFiles(code);
    return production
      .filter((file) => added.has(code.pathOf(file)))
      .flatMap((file) =>
        [...importsOf(file)]
          .filter(([target, names]) => production.includes(target) && !added.has(code.pathOf(target)) && mostlyCalls(file, names, limits["layer-calling-functions-share-min"]))
          .flatMap(([target]): Candidate[] => {
            const others = production.filter((other) => other !== file && importsOf(other).has(target)).map((other) => code.pathOf(other));
            if (others.length === 0) return [];
            const path = code.pathOf(file);
            const targetPath = code.pathOf(target);
            return [
              {
                summary: `${path} is new and calls into ${targetPath}, which ${String(others.length)} other files still import directly`,
                criterion:
                  "Replace, don't layer. The new file calls into an existing module that other code still uses directly. It is a violation when the new file is a second path to the same job: a wrapper, a shim or a newer version that sits beside the old way, so a caller now has two ways to do one thing. It is fine when the new file does a different job that is built on the existing module.",
                evidence: [
                  excerpt(`New file, ${path}`, file),
                  excerpt(`Existing module, ${targetPath}`, target),
                  `Files that still import ${targetPath} directly: ${others.join(", ")}`,
                ].join("\n\n"),
                file: path,
                line: 1,
                subject: named(targetPath),
                fix: "design-doctrine › Replace, don't layer",
              },
            ];
          }),
      );
  },
};
