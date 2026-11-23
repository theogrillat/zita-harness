import { Node } from "ts-morph";
import { type CodeScan, findingAt, productionFiles } from "../code.ts";
import { callSites, functionsIn, nameOf } from "../functions.ts";
import { scopeOf } from "../scope.ts";

const MIN_CALL_SITES = 5;
const NEARLY_ALWAYS = 0.9;

function isLiteral(node: Node | undefined): node is Node {
  return Node.isStringLiteral(node) || Node.isNumericLiteral(node) || Node.isTrueLiteral(node) || Node.isFalseLiteral(node) || Node.isNullLiteral(node);
}

/** The literal most call sites pass at one position, with how many pass it. */
function usualLiteral(values: readonly string[]): [string, number] | undefined {
  const counts = values.reduce((seen, value) => seen.set(value, (seen.get(value) ?? 0) + 1), new Map<string, number>());
  return [...counts].toSorted(([, first], [, second]) => second - first)[0];
}

/** A required parameter that nearly every caller sets to the same literal. */
export const commonCaseSimpleScan: CodeScan = {
  id: "DES-6",
  roles: [],
  blocking: true,
  run(code, repo) {
    const scope = scopeOf("DES-6", code, repo);
    return productionFiles(code)
      .filter(scope.judges)
      .flatMap(functionsIn)
      .flatMap((fn) => {
        const calls = callSites(code, fn);
        if (calls === null || calls.length < MIN_CALL_SITES) return [];
        return fn
          .getParameters()
          .filter((parameter) => !parameter.isOptional() && !parameter.isRestParameter())
          .flatMap((parameter, index) => {
            const literals = calls
              .map((call) => call.getArguments()[index])
              .filter(isLiteral)
              .map((literal) => literal.getText());
            const usual = usualLiteral(literals);
            return usual !== undefined && usual[1] / calls.length >= NEARLY_ALWAYS && scope.reports(parameter)
              ? [
                  findingAt(code, parameter, {
                    blocking: true,
                    message: `${String(usual[1])} of ${String(calls.length)} callers of ${nameOf(fn) ?? "this function"} pass ${usual[0]} for ${parameter.getName()}. Make that the default, so the common call is the short one`,
                    fix: "deep-modules › Pull complexity down",
                  }),
                ]
              : [];
          });
      });
  },
};
