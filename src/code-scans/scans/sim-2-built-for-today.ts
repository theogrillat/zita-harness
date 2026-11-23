import { type InterfaceDeclaration, Node, type Symbol as MorphSymbol, SyntaxKind } from "ts-morph";
import type { Found } from "../../turn-end/findings.ts";
import { type Code, type CodeScan, findingAt, productionFiles } from "../code.ts";
import { callSites, functionsIn, nameOf } from "../functions.ts";
import { type InScope, scopeOf } from "../scope.ts";

const FIX = "design-doctrine › Build for today";

/** An interface that promises behaviour, not a plain data shape. */
function hasBehaviour(declaration: InterfaceDeclaration): boolean {
  return declaration.getMethods().length > 0 || declaration.getProperties().some((property) => Node.isFunctionTypeNode(property.getTypeNode()));
}

/**
 * How many things implement an interface: classes that say so, classes built
 * where one is expected, and object literals written where one is expected.
 * A fake built in a test counts, which is why tests are searched too. So does
 * a class that is not ours, such as one the platform provides: it cannot say
 * `implements`, and standing in front of it is what an interface is for.
 */
function implementations(code: Code, declaration: InterfaceDeclaration): number {
  const symbol = declaration.getSymbol();
  const declared = code.files
    .flatMap((file) => file.getClasses())
    .filter((classDeclaration) => classDeclaration.getImplements().some((clause) => code.same(clause.getType().getSymbol(), symbol)))
    .map((classDeclaration) => classDeclaration.getSymbol());
  const built = code.files
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.NewExpression))
    .filter((created) => code.same(created.getContextualType()?.getSymbol(), symbol))
    .map((created) => created.getType().getSymbol());
  const classes: MorphSymbol[] = [];
  for (const found of [...declared, ...built]) if (found !== undefined && !classes.some((known) => code.same(known, found))) classes.push(found);
  const literals = code.files
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression))
    .filter((literal) => code.same(literal.getContextualType()?.getSymbol(), symbol));
  return classes.length + literals.length;
}

/** Interfaces with behaviour that fewer than `min` things implement. One with none is not this check's to report. */
function loneImplementations(code: Code, scope: InScope, min: number): Found[] {
  return productionFiles(code)
    .filter(scope.judges)
    .flatMap((file) => file.getInterfaces())
    .filter((declaration) => scope.reports(declaration) && hasBehaviour(declaration))
    .flatMap((declaration) => {
      const count = implementations(code, declaration);
      if (count === 0 || count >= min) return [];
      const message =
        count === 1
          ? `${declaration.getName()} has one implementation and no fake. An interface earns its place when a second thing implements it: use the implementation directly until then, or add the fake that tests need`
          : `${declaration.getName()} has ${String(count)} implementations, and this repo asks for ${String(min)} before an interface earns its place: use the implementations directly until then`;
      return [findingAt(code, declaration, { blocking: true, message, fix: FIX })];
    });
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
  run(code, repo, limits) {
    const scope = scopeOf("SIM-2", code, repo);
    return [...loneImplementations(code, scope, limits["interface-implementations-min"]), ...unusedOptions(code, scope)];
  },
};
