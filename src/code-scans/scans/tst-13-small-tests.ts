import type { CodeScan } from "../code.ts";
import { findingIn, lineIn, testModel } from "../model.ts";
import { measured } from "../../turn-end/findings.ts";
import { scopeOf } from "../scope.ts";

/** Changed tests that are long, or spend most of their length on setup. */
export const smallTestsScan: CodeScan = {
  id: "TST-13",
  roles: ["test"],
  blocking: false,
  run(code, repo, limits) {
    const scope = scopeOf("TST-13", code, repo);
    return testModel(code)
      .filter((file) => scope.judgesPath(file.path))
      .flatMap((file) =>
        file.tests
          .filter((test) => scope.reportsAt(file.path, test.line))
          .flatMap((test) => {
            const lines = test.endLine - test.line + 1;
            const setup = test.firstAssertion ?? test.statements;
            return lines > limits["test-lines-max"] || setup > limits["test-setup-statements-max"]
              ? [
                  findingIn(file, test.line, {
                    blocking: false,
                    // The test is named by the line it starts on, which holds its title; its size is the measure.
                    subject: measured(lineIn(file, test.line), lines),
                    message: `this test is ${String(lines)} lines with ${String(setup)} statements before its first assertion. A test that needs this much setup is telling you the code is hard to reach: move shared setup into a named builder, or simplify what it tests`,
                    fix: "testing › Readable tests",
                  }),
                ]
              : [];
          }),
      );
  },
};
