import { type MethodDeclaration, Node, SyntaxKind } from "ts-morph";
import { type CodeScan, findingAt, productionFiles } from "../code.ts";
import { scopeOf } from "../scope.ts";

/** Below this many reads of another object, a method is just using it. */
const MIN_READS = 3;

/** How often a method reads members of each thing: `this`, or one of its parameters. */
function readsByOwner(method: MethodDeclaration): Map<string, number> {
  const parameters = new Set(method.getParameters().map((parameter) => parameter.getName()));
  return method
    .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
    .map((access) => access.getExpression())
    .filter((owner) => owner.getKind() === SyntaxKind.ThisKeyword || (Node.isIdentifier(owner) && parameters.has(owner.getText())))
    .map((owner) => owner.getText())
    .reduce((counts, owner) => counts.set(owner, (counts.get(owner) ?? 0) + 1), new Map<string, number>());
}

/** A method that reads more of one parameter than of its own object. */
export const featureEnvyScan: CodeScan = {
  id: "SIM-12",
  roles: [],
  blocking: true,
  run(code, repo) {
    const scope = scopeOf("SIM-12", code, repo);
    return productionFiles(code)
      .filter(scope.judges)
      .flatMap((file) => file.getClasses())
      .flatMap((classDeclaration) => classDeclaration.getMethods())
      .filter(scope.reports)
      .flatMap((method) => {
        const reads = readsByOwner(method);
        const own = reads.get("this") ?? 0;
        const [envied] = [...reads].filter(([owner]) => owner !== "this").toSorted(([, first], [, second]) => second - first);
        return envied !== undefined && envied[1] >= MIN_READS && envied[1] > own
          ? [
              findingAt(code, method, {
                blocking: true,
                message: `${method.getName()} reads ${envied[0]} ${String(envied[1])} times and its own object ${String(own)} times. The logic belongs with the data it uses: move it to ${envied[0]}'s type, or ask that object for the answer`,
                fix: "deep-modules › Tell, don't ask",
              }),
            ]
          : [];
      });
  },
};
