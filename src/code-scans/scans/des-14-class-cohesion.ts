import { type ClassDeclaration, SyntaxKind } from "ts-morph";
import { type CodeScan, findingAt, productionFiles } from "../code.ts";
import { scopeOf } from "../scope.ts";

/** The members of its own class a method touches through `this`. */
function membersUsed(classDeclaration: ClassDeclaration): Map<string, Set<string>> {
  return new Map(
    classDeclaration
      .getMethods()
      .filter((method) => !method.isStatic())
      .map((method) => [
        method.getName(),
        new Set(
          method
            .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
            .filter((access) => access.getExpression().getKind() === SyntaxKind.ThisKeyword)
            .map((access) => access.getName()),
        ),
      ]),
  );
}

/**
 * LCOM4: the groups of methods that share nothing. Two methods belong together
 * when one calls the other or both touch the same field.
 */
function unrelatedGroups(classDeclaration: ClassDeclaration): string[][] {
  const used = membersUsed(classDeclaration);
  const related = (first: string, second: string): boolean => {
    const firstUses = used.get(first) ?? new Set<string>();
    const secondUses = used.get(second) ?? new Set<string>();
    return firstUses.has(second) || secondUses.has(first) || [...firstUses].some((member) => !used.has(member) && secondUses.has(member));
  };
  return [...used.keys()].reduce<string[][]>((groups, method) => {
    const joined = groups.filter((group) => group.some((member) => related(member, method)));
    const apart = groups.filter((group) => !joined.includes(group));
    return [...apart, [...joined.flat(), method]];
  }, []);
}

export const classCohesionScan: CodeScan = {
  id: "DES-14",
  roles: [],
  blocking: true,
  run(code, repo, limits) {
    const scope = scopeOf("DES-14", code, repo);
    return productionFiles(code)
      .filter(scope.judges)
      .flatMap((file) => file.getClasses())
      .filter(scope.reports)
      .flatMap((classDeclaration) => {
        const groups = unrelatedGroups(classDeclaration);
        return groups.length > limits["class-method-groups-max"]
          ? [
              findingAt(code, classDeclaration, {
                blocking: true,
                message: `this class is ${String(groups.length)} groups of methods that share no field and never call each other (${groups.map((group) => group.join(", ")).join(" | ")}). Each group is its own job: split the class along them`,
                fix: "deep-modules › One job",
              }),
            ]
          : [];
      });
  },
};
