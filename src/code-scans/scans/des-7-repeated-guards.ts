import { type CallExpression, Node, SyntaxKind } from "ts-morph";
import { type CodeScan, findingAt, productionFiles } from "../code.ts";
import { calledFunction, type FunctionLike, nameOf } from "../functions.ts";
import { scopeOf } from "../scope.ts";


type Guard = "try/catch" | "fallback for nothing";

/**
 * How a call site protects itself from what the call can do, if it does. A
 * try block of `maxTryStatements` or fewer exists for the one call inside it.
 */
function guardAround(call: CallExpression, maxTryStatements: number): Guard | null {
  const parent = call.getParent();
  if (Node.isBinaryExpression(parent) && parent.getLeft() === call && parent.getOperatorToken().getKind() === SyntaxKind.QuestionQuestionToken) {
    return "fallback for nothing";
  }
  const tryBlock = call.getFirstAncestorByKind(SyntaxKind.TryStatement)?.getTryBlock();
  return tryBlock !== undefined && tryBlock.getStatements().length <= maxTryStatements && call.getAncestors().includes(tryBlock) ? "try/catch" : null;
}

interface GuardedCallee {
  callee: FunctionLike;
  guard: Guard;
  sites: number;
}

/** The same guard written around the same function at three or more call sites, by default. */
export const repeatedGuardsScan: CodeScan = {
  id: "DES-7",
  roles: [],
  blocking: true,
  run(code, repo, limits) {
    const scope = scopeOf("DES-7", code, repo);
    const guarded = productionFiles(code)
      .filter(scope.judges)
      .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
      .flatMap((call) => {
        const callee = calledFunction(call);
        const guard = guardAround(call, limits["guarding-try-statements-max"]);
        return callee === null || guard === null ? [] : [{ callee, guard }];
      })
      .reduce((groups, { callee, guard }) => {
        const key = `${code.pathOf(callee)}:${String(callee.getStart())}:${guard}`;
        const group = groups.get(key) ?? { callee, guard, sites: 0 };
        return groups.set(key, { ...group, sites: group.sites + 1 });
      }, new Map<string, GuardedCallee>());
    return [...guarded.values()]
      .filter(({ callee, sites }) => sites >= limits["repeated-guard-callers-min"] && scope.reports(callee))
      .map(({ callee, guard, sites }) =>
        findingAt(code, callee, {
          blocking: true,
          message: `${String(sites)} callers wrap ${nameOf(callee) ?? "this function"} in the same ${guard}. Handle that case once, inside it, and give every caller the simple result`,
          fix: "deep-modules › Pull complexity down",
        }),
      );
  },
};
