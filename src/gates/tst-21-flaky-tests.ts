import { named, type Found, type TurnEndCheck } from "../turn-end/findings.ts";
import { runnerOff } from "../turn-end/checks/tests.ts";
import { runProject, testProjects } from "../turn-end/test-runner.ts";
import type { TestCase } from "../turn-end/test-reports.ts";
import { noInstalled, oneAtATime, PUSH } from "./common.ts";
import { withScratchTree } from "./scratch-tree.ts";

type Outcome = Pick<TestCase, "file" | "name" | "status">;

/** TST-21: the tests that passed in some runs of the same code and failed in others. */
export function flakyTests(runs: readonly (readonly Outcome[])[]): Found[] {
  const key = (test: Outcome) => `${test.file ?? ""} ${test.name}`;
  const tests = new Map(runs.flat().map((test) => [key(test), test]));
  return [...tests].flatMap(([name, test]): Found[] => {
    const statuses = runs.map((run) => run.find((other) => key(other) === name)?.status);
    const passed = statuses.filter((status) => status === "passed").length;
    const failed = statuses.filter((status) => status === "failed").length;
    return passed > 0 && failed > 0
      ? [
          {
            blocking: true,
            subject: named(test.name),
            message: `this test passed ${String(passed)} times and failed ${String(failed)} times on the same code: ${test.name}. It depends on order, time or something another test left behind: give it its own inputs and a clock it controls`,
            ...(test.file === null ? {} : { file: test.file }),
            fix: "testing › Isolation and speed",
          },
        ]
      : [];
  });
}

/**
 * Reruns each project's tests on a copy of the tree, as the push runs them:
 * those the change affects, or the full suite of a project that cannot pick
 * them. Each rerun is shuffled with the project's shuffle arguments; without
 * them, it keeps the runner's order and still catches a test that depends on
 * time. Off while a project the stack reads does not list its installed
 * folders: the copy would hold none of its packages.
 */
export const flakyTestsCheck: TurnEndCheck = {
  id: "TST-21",
  roles: [],
  stages: PUSH,
  unavailable: async (where) => (await runnerOff(where)) ?? noInstalled(where),
  async run(repo, layout, tools) {
    return oneAtATime(tools, () =>
      withScratchTree(tools, async (tree) => {
        const runs: TestCase[][] = [];
        for (let index = 1; index <= tools.thresholds["flaky-test-reruns"]; index += 1) {
          const cases: TestCase[] = [];
          for (const project of testProjects(tools)) {
            const run = await runProject(project, tools, { base: tree.base, stage: "push", repo, layout, shuffle: true, coverage: false });
            if (run !== null) cases.push(...run.cases);
          }
          runs.push(cases);
        }
        return flakyTests(runs);
      }),
    );
  },
};
