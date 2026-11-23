import { type CallExpression, Node, SyntaxKind } from "ts-morph";
import { type CodeScan, findingAt, testFiles } from "../code.ts";
import { scopeOf } from "../scope.ts";

const MAX_LINES = 30;
const MAX_SETUP_STATEMENTS = 8;
const TEST_CALL = /^(it|test)\b/;

/** The body of each it(...) or test(...) in a file. */
function testBodies(calls: readonly CallExpression[]): { call: CallExpression; statements: Node[] }[] {
  return calls
    .filter((call) => TEST_CALL.test(call.getExpression().getText()))
    .flatMap((call) => {
      const callback = call.getArguments().at(-1);
      const body = Node.isArrowFunction(callback) || Node.isFunctionExpression(callback) ? callback.getBody() : undefined;
      return Node.isBlock(body) ? [{ call, statements: body.getStatements() }] : [];
    });
}

/** Changed tests that are long, or spend most of their length on setup. */
export const smallTestsScan: CodeScan = {
  id: "TST-13",
  roles: ["test"],
  blocking: false,
  run(code, repo) {
    const scope = scopeOf("TST-13", code, repo);
    return testFiles(code)
      .filter(scope.judges)
      .flatMap((file) => testBodies(file.getDescendantsOfKind(SyntaxKind.CallExpression)))
      .filter(({ call }) => scope.reports(call))
      .flatMap(({ call, statements }) => {
        const lines = call.getEndLineNumber() - call.getStartLineNumber() + 1;
        const firstAssertion = statements.findIndex((statement) => statement.getText().includes("expect("));
        const setup = firstAssertion === -1 ? statements.length : firstAssertion;
        return lines > MAX_LINES || setup > MAX_SETUP_STATEMENTS
          ? [
              findingAt(code, call, {
                blocking: false,
                message: `this test is ${String(lines)} lines with ${String(setup)} statements before its first assertion. A test that needs this much setup is telling you the code is hard to reach: move shared setup into a named builder, or simplify what it tests`,
                fix: "testing › Readable tests",
              }),
            ]
          : [];
      });
  },
};
