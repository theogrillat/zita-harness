import type { CodeScan } from "../code.ts";
import { type Assertion, findingIn, testModel } from "../model.ts";
import { scopeOf } from "../scope.ts";
import { measured } from "../../turn-end/findings.ts";

type Kind = "outputs" | "values read back" | "calls";

/** What an assertion checks, in the words of the finding. */
const KINDS = { "result of a call": "outputs", value: "values read back", "calls made": "calls" } as const satisfies Record<Assertion["on"], Kind>;

/** For each changed test file, what its assertions check. */
export const outputsNotCallsScan: CodeScan = {
  id: "TST-14",
  roles: ["test"],
  blocking: false,
  run(code, repo) {
    const scope = scopeOf("TST-14", code, repo);
    return testModel(code)
      .filter((file) => scope.judgesPath(file.path) && scope.reportsAt(file.path, file.line))
      .flatMap((file) => {
        const kinds = file.assertions.map((assertion) => KINDS[assertion.on]);
        const count = (kind: Kind): number => kinds.filter((found) => found === kind).length;
        return kinds.length === 0
          ? []
          : [
              findingIn(file, file.line, {
                blocking: false,
                // How many assertions check calls: the number this check asks to keep down.
                subject: measured(file.path, count("calls")),
                message: `${String(kinds.length)} assertions: ${String(count("outputs"))} on outputs, ${String(count("values read back"))} on values read back, ${String(count("calls"))} on calls`,
                fix: "testing › Fake only what you don't own",
              }),
            ];
      });
  },
};
