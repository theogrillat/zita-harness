import { type CallExpression, Node, SyntaxKind } from "ts-morph";
import { type CodeScan, findingAt, testFiles } from "../code.ts";
import { scopeOf } from "../scope.ts";

type Kind = "outputs" | "values read back" | "calls";

const CALL_MATCHER = /^(toHaveBeenCalled|toBeCalled|toHaveReturned)/;

/** What an expect(...) checks: what came out, a value read back afterwards, or which calls were made. */
function kindOf(expectCall: CallExpression): Kind {
  const matcher = expectCall
    .getFirstAncestorByKind(SyntaxKind.ExpressionStatement)
    ?.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
    .map((access) => access.getName())
    .find((name) => name.startsWith("to"));
  if (matcher !== undefined && CALL_MATCHER.test(matcher)) return "calls";
  const [subject] = expectCall.getArguments();
  return Node.isCallExpression(subject) || Node.isAwaitExpression(subject) ? "outputs" : "values read back";
}

/** For each changed test file, what its assertions check. */
export const outputsNotCallsScan: CodeScan = {
  id: "TST-14",
  roles: ["test"],
  blocking: false,
  run(code, repo) {
    const scope = scopeOf("TST-14", code, repo);
    return testFiles(code)
      .filter((file) => scope.judges(file) && scope.reports(file))
      .flatMap((file) => {
        const kinds = file
          .getDescendantsOfKind(SyntaxKind.CallExpression)
          .filter((call) => call.getExpression().getText() === "expect")
          .map(kindOf);
        const count = (kind: Kind): string => String(kinds.filter((found) => found === kind).length);
        return kinds.length === 0
          ? []
          : [
              findingAt(code, file, {
                blocking: false,
                message: `${String(kinds.length)} assertions: ${count("outputs")} on outputs, ${count("values read back")} on values read back, ${count("calls")} on calls`,
                fix: "testing › Fake only what you don't own",
              }),
            ];
      });
  },
};
