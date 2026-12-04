import { type InterfaceDeclaration, Node, type Symbol as MorphSymbol, SyntaxKind } from "ts-morph";
import type { Found } from "../../turn-end/findings.ts";
import { type Code, type CodeScan, findingAt, keyOf, productionFiles } from "../code.ts";
import { callSites, functionsIn, nameOf } from "../functions.ts";
import { type InScope, scopeOf } from "../scope.ts";

const FIX = "design-doctrine › Build for today";

/** An interface that promises behaviour, not a plain data shape. */
function hasBehaviour(declaration: InterfaceDeclaration): boolean {
  return declaration.getMethods().length > 0 || declaration.getProperties().some((property) => Node.isFunctionTypeNode(property.getTypeNode()));
}

/**
 * How many things implement each of `interfaces`, by the interface's key:
 * classes that say so, classes built where one is expected, and object
 * literals written where one is expected. A fake built in a test counts, which
 * is why tests are searched too. So does a class that is not ours, such as one
 * the platform provides: it cannot say `implements`, and standing in front of
 * it is what an interface is for.
 *
 * Every file is walked once and every `new` and object literal is typed once,
 * whatever the number of interfaces: typing them once per interface does not
 * finish on a large repo.
 */
function implementationCounts(code: Code, interfaces: readonly InterfaceDeclaration[]): Map<string, number> {
  const classes = new Map<string, Set<MorphSymbol | string>>();
  const literals = new Map<string, number>();
  for (const declaration of interfaces) {
    const key = keyOf(declaration.getSymbol());
    if (key === undefined) continue;
    classes.set(key, new Set());
    literals.set(key, 0);
  }
  // A class found twice, declared and built, counts once.
  const addClass = (implemented: MorphSymbol | undefined, found: MorphSymbol | undefined): void => {
    const key = keyOf(implemented);
    if (found !== undefined && key !== undefined) classes.get(key)?.add(keyOf(found) ?? found);
  };
  for (const file of code.files) {
    for (const classDeclaration of file.getClasses())
      for (const clause of classDeclaration.getImplements()) addClass(clause.getType().getSymbol(), classDeclaration.getSymbol());
    for (const created of file.getDescendantsOfKind(SyntaxKind.NewExpression)) addClass(created.getContextualType()?.getSymbol(), created.getType().getSymbol());
    for (const literal of file.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
      const key = keyOf(literal.getContextualType()?.getSymbol());
      const count = key === undefined ? undefined : literals.get(key);
      if (key !== undefined && count !== undefined) literals.set(key, count + 1);
    }
  }
  return new Map([...classes].map(([key, found]) => [key, found.size + (literals.get(key) ?? 0)]));
}

function loneImplementations(code: Code, scope: InScope): Found[] {
  const judged = productionFiles(code)
    .filter(scope.judges)
    .flatMap((file) => file.getInterfaces())
    .filter((declaration) => scope.reports(declaration) && hasBehaviour(declaration));
  if (judged.length === 0) return [];
  const counts = implementationCounts(code, judged);
  return judged
    .filter((declaration) => counts.get(keyOf(declaration.getSymbol()) ?? "") === 1)
    .map((declaration) =>
      findingAt(code, declaration, {
        blocking: true,
        message: `${declaration.getName()} has one implementation and no fake. An interface earns its place when a second thing implements it: use the implementation directly until then, or add the fake that tests need`,
        fix: FIX,
      }),
    );
}

/** Optional parameters that no caller has ever passed. */
function unusedOptions(code: Code, scope: InScope): Found[] {
  return productionFiles(code)
    .filter(scope.judges)
    .flatMap(functionsIn)
    .flatMap((fn) => {
      const calls = callSites(code, fn);
      if (calls === null || calls.length === 0) return [];
      return fn
        .getParameters()
        .filter((parameter, index) => parameter.isOptional() && calls.every((call) => call.getArguments().length <= index) && scope.reports(parameter))
        .map((parameter) =>
          findingAt(code, parameter, {
            blocking: true,
            message: `no caller of ${nameOf(fn) ?? "this function"} passes ${parameter.getName()}. An option nobody uses is code for later: remove it, and add it back with the caller that needs it`,
            fix: FIX,
          }),
        );
    });
}

export const builtForTodayScan: CodeScan = {
  id: "SIM-2",
  roles: [],
  blocking: true,
  run(code, repo) {
    const scope = scopeOf("SIM-2", code, repo);
    return [...loneImplementations(code, scope), ...unusedOptions(code, scope)];
  },
};
