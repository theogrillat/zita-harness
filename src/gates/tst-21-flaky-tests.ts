import { notListed, settingOff, STACK_FILE } from "../stack.ts";
import { named, type Found, type TurnEndCheck } from "../turn-end/findings.ts";
import { commandsOff, NO_TEST_COMMAND, runProject, testProjects, type TestProject } from "../turn-end/test-runner.ts";
import type { Where } from "../turn-end/toolbox.ts";
import type { TestCase } from "../turn-end/test-reports.ts";
import { oneAtATime, PUSH } from "./common.ts";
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
            subject: named(test.name),
            message: `this test passed ${String(passed)} times and failed ${String(failed)} times on the same code: ${test.name}. It depends on order, time or something another test left behind: give it its own inputs and a clock it controls`,
            ...(test.file === null ? {} : { file: test.file }),
            fix: "testing › Isolation and speed",
          },
        ]
      : [];
  });
}

/** The projects the reruns run, those that name their related tests, and the ones they skip: a full suite is never rerun. */
function byRelated(where: Pick<Where, "stack" | "roles">): { reran: TestProject[]; skipped: TestProject[] } {
  const projects = testProjects(where);
  return { reran: projects.filter((project) => project.tests.related !== undefined), skipped: projects.filter((project) => project.tests.related === undefined) };
}

const relatedSetting = (project: TestProject) => `projects.${project.name}.tests.related`;

/**
 * Reruns on a copy of the tree the tests each project's related command picks
 * for the change. A project without one is not rerun: its full suite already
 * ran once at this push, and three more runs would make the push far too
 * slow. The push and `/zita status` say TST-21 is off there, and never block
 * for it. Each rerun is shuffled with the project's shuffle arguments;
 * without them, it keeps the runner's order and still catches a test that
 * depends on time. Off while no project names its related tests, or while a
 * project it reruns cannot run its tests or does not list its installed
 * folders: the copy would hold none of its packages.
 */
export const flakyTestsCheck: TurnEndCheck = {
  id: "TST-21",
  roles: [],
  stages: PUSH,
  async unavailable(where) {
    const { reran, skipped } = byRelated(where);
    if (reran.length === 0) return skipped.length === 0 ? NO_TEST_COMMAND : settingOff(where.stack, skipped.map(relatedSetting).join(", "));
    const names = new Set(reran.map((project) => project.name));
    const off = await commandsOff({ ...where, roles: { ...where.roles, projects: where.roles.projects.filter((project) => names.has(project.name)) } });
    return off ?? notListed(where.stack, "installed", [...names]);
  },
  async offIn(where) {
    const { reran, skipped } = byRelated(where);
    if (reran.length === 0 || skipped.length === 0) return null;
    return `off in ${skipped.map((project) => project.name).join(", ")}: not set in .zita/${STACK_FILE}: ${skipped.map(relatedSetting).join(", ")}`;
  },
  async run(repo, layout, tools) {
    const { reran } = byRelated(tools);
    return oneAtATime(tools, "TST-21", () =>
      withScratchTree(tools, async (tree) => {
        const runs: TestCase[][] = [];
        for (let index = 1; index <= tools.thresholds["flaky-test-reruns"]; index += 1) {
          const cases: TestCase[] = [];
          for (const project of reran) {
            const run = await runProject(project, tools, {
              base: tree.base,
              stage: "push",
              repo,
              layout,
              shuffle: true,
              coverage: false,
              step: `the test command of ${project.name}, TST-21 rerun ${String(index)}`,
            });
            if (run !== null) cases.push(...run.cases);
          }
          runs.push(cases);
        }
        return flakyTests(runs);
      }, "TST-21"),
    );
  },
};
