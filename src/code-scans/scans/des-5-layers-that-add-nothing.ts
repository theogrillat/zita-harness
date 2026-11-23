import { dirname } from "node:path";
import { SyntaxKind } from "ts-morph";
import { type CodeScan, findingAt, productionFiles } from "../code.ts";
import { calledFunction, functionsIn, namedParameters, nameOf } from "../functions.ts";
import { scopeOf } from "../scope.ts";

/**
 * A function that takes mostly the same parameters as a function it calls in
 * another folder. The outer one repeats the inner one's interface, so the
 * layer between them adds a name and little else.
 */
export const layersThatAddNothingScan: CodeScan = {
  id: "DES-5",
  roles: [],
  blocking: false,
  run(code, repo, limits) {
    const scope = scopeOf("DES-5", code, repo);
    return productionFiles(code)
      .filter(scope.judges)
      .flatMap(functionsIn)
      .filter(scope.reports)
      .flatMap((outer) => {
        const outerNames = namedParameters(outer);
        const repeated = outer
          .getDescendantsOfKind(SyntaxKind.CallExpression)
          .map(calledFunction)
          .find((inner) => {
            if (inner === null || dirname(code.pathOf(inner)) === dirname(code.pathOf(outer))) return false;
            const shared = namedParameters(inner).filter((name) => outerNames.includes(name)).length;
            return shared >= limits["layer-shared-parameters-min"] && shared / outerNames.length >= limits["layer-shared-parameters-share-min"];
          });
        return repeated === undefined || repeated === null
          ? []
          : [
              findingAt(code, outer, {
                blocking: false,
                message: `${nameOf(outer) ?? "this function"} takes nearly the same parameters as ${nameOf(repeated) ?? "the function it calls"} in ${code.pathOf(repeated)}. A layer that repeats the interface below it hides nothing: merge the two, or make this one decide something`,
                fix: "deep-modules › Depth",
              }),
            ];
      });
  },
};
