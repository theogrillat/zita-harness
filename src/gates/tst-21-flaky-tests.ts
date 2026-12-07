import { settingOff } from "../stack.ts";
import { named, type Found, type TurnEndCheck } from "../turn-end/findings.ts";
import { runnerOff } from "../turn-end/checks/tests.ts";
import { runProject, testProjects, type TestProject } from "../turn-end/test-runner.ts";
import type { Where } from "../turn-end/toolbox.ts";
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

/** The projects with tests the reruns pick for the change: those that name their related tests. The others' full suite is never rerun. */
const rerun = (where: Pick<Where, "stack" | "roles">) => testProjects(where).filter((project) => project.tests.related !== undefined);
const notRerun = (where: Pick<Where, "stack" | "roles">) => testProjects(where).filter((project) => project.tests.related === undefined);
const relatedSetting = (project: TestProject) => `projects.${project.name}.tests.related`;

/** Where TST-21 is off, and the setting each project needs. */
const offIn = (projects: readonly TestProject[]) =>
  `off in ${projects.map((project) => project.name).join(", ")}: it needs ${projects.map(relatedSetting).join(", ")}`;

/**
 * Reruns on a copy of the tree the tests each project's related command picks
 * for the change; a project without one is not rerun, since its full suite
 * would make the push far too slow, and the push says TST-21 is off there.
 * Each rerun is shuffled with the project's shuffle arguments; without them,
 * it keeps the runner's order and still catches a test that depends on time.
 * Off while no project names its related tests, and while a project the
 * stack reads does not list its installed folders: the copy would hold none
 * of its packages.
 */
export const flakyTestsCheck: TurnEndCheck = {
  id: "TST-21",
  roles: [],
  stages: PUSH,
  unavailable: async (where) => {
    const off = (await runnerOff(where)) ?? noInstalled(where);
    if (off !== null) return off;
    return rerun(where).length > 0 ? null : settingOff(where.stack, notRerun(where).map(relatedSetting).join(", "));
  },
  // It runs at push as ever: this only says where it is off, for `/zita status`.
  stagesHere: async (where) => {
    const skipped = notRerun(where);
    return skipped.length === 0 || rerun(where).length === 0 ? null : { stages: PUSH, reason: offIn(skipped) };
  },
  async run(repo, layout, tools) {
    const skipped: Found[] = notRerun(tools).map((project) => ({
      blocking: false,
      subject: named(`off in ${project.name}`),
      message: `${offIn([project])}: its full suite is not rerun`,
    }));
    const flaky = await oneAtATime(tools, () =>
      withScratchTree(tools, async (tree) => {
        const runs: TestCase[][] = [];
        for (let index = 1; index <= tools.thresholds["flaky-test-reruns"]; index += 1) {
          const cases: TestCase[] = [];
          for (const project of rerun(tools)) {
            const run = await runProject(project, tools, { base: tree.base, stage: "push", repo, layout, shuffle: true, coverage: false });
            if (run !== null) cases.push(...run.cases);
          }
          runs.push(cases);
        }
        return flakyTests(runs);
      }),
    );
    return [...flaky, ...skipped];
  },
};
