import type { Found, TurnEndCheck } from "../turn-end/findings.ts";
import { changedCode } from "../turn-end/checks/tests.ts";
import { noRunner, oneAtATime, PUSH, runVitestIn, type TestOutcome } from "./common.ts";
import { withScratchTree } from "./scratch-tree.ts";

/** TST-21: the tests that passed in some runs of the same code and failed in others. */
export function flakyTests(runs: readonly (readonly TestOutcome[])[]): Found[] {
  const key = (test: TestOutcome) => `${test.file} ${test.name}`;
  const tests = new Map(runs.flat().map((test) => [key(test), test]));
  return [...tests].flatMap(([name, test]): Found[] => {
    const statuses = runs.map((run) => run.find((other) => key(other) === name)?.status);
    const passed = statuses.filter((status) => status === "passed").length;
    const failed = statuses.filter((status) => status === "failed").length;
    return passed > 0 && failed > 0
      ? [
          {
            blocking: true,
            message: `this test passed ${String(passed)} times and failed ${String(failed)} times on the same code: ${test.name}. It depends on order, time or something another test left behind: give it its own inputs and a clock it controls`,
            file: test.file,
            fix: "testing › Isolation and speed",
          },
        ]
      : [];
  });
}

/** Reruns the tests the change affects, on a copy of the tree, in a new order each time. */
export const flakyTestsCheck: TurnEndCheck = {
  id: "TST-21",
  roles: [],
  stages: PUSH,
  unavailable: noRunner,
  async run(repo, _layout, tools) {
    const changed = changedCode(repo);
    if (changed.length === 0) return [];
    return oneAtATime(tools, () =>
      withScratchTree(tools, async (tree) => {
        const runs: TestOutcome[][] = [];
        for (let index = 1; index <= tools.thresholds["flaky-test-reruns"]; index += 1)
          runs.push(await runVitestIn(tree, tools, ["related", "--run", ...changed, "--sequence.shuffle"], `rerun-${String(index)}`));
        return flakyTests(runs);
      }),
    );
  },
};
