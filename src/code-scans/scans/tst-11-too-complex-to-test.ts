import { Node, SyntaxKind } from "ts-morph";
import { type CodeScan, findingAt, productionFiles } from "../code.ts";
import { complexity, type FunctionLike, functionsIn, nameOf } from "../functions.ts";
import { scopeOf } from "../scope.ts";

/** The imported things a function calls on: the other code it has to coordinate. */
function collaborators(fn: FunctionLike): Set<string> {
  const imported = new Set(
    fn
      .getSourceFile()
      .getImportDeclarations()
      .filter((declaration) => !declaration.isTypeOnly())
      .flatMap((declaration) => declaration.getNamedImports())
      .filter((specifier) => !specifier.isTypeOnly())
      .map((specifier) => specifier.getAliasNode()?.getText() ?? specifier.getName()),
  );
  return new Set(
    fn
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .filter((identifier) => !Node.isImportSpecifier(identifier.getParent()))
      .map((identifier) => identifier.getText())
      .filter((name) => imported.has(name)),
  );
}

/**
 * Changed functions that both decide a lot and coordinate a lot. Code like
 * that needs many fakes to test and still leaves branches unreached.
 */
export const tooComplexToTestScan: CodeScan = {
  id: "TST-11",
  roles: [],
  blocking: false,
  run(code, repo, limits) {
    const scope = scopeOf("TST-11", code, repo);
    const matchCalls = new Set(code.settings.matchCalls);
    return productionFiles(code)
      .filter(scope.judges)
      .flatMap(functionsIn)
      .filter(scope.reports)
      .flatMap((fn) => {
        const branches = complexity(fn, matchCalls);
        const others = collaborators(fn);
        return branches >= limits["complex-function-complexity-min"] && others.size >= limits["complex-function-imports-min"]
          ? [
              findingAt(code, fn, {
                blocking: false,
                message: `${nameOf(fn) ?? "this function"} has complexity ${String(branches)} and works with ${String(others.size)} imports (${[...others].join(", ")}). It decides and coordinates at once: move the decisions into a pure domain function and leave the calls here`,
                fix: "functional-core › Values in, values out",
              }),
            ]
          : [];
      });
  },
};
