import { notListed, settingOff, STACK_FILE } from "../stack.ts";
import { named, type Found, type TurnEndCheck } from "../turn-end/findings.ts";
import { stageTests, startTests } from "../turn-end/checks/tests.ts";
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
 * The stage's run of the tests, the one BLD-2 reads, is the first run. Only
 * the test files where a test failed in it are run again, on a copy of the
 * tree, `flaky-test-reruns` times, each with the project's related command
 * given those files: a test file is related to itself. A test that failed
 * once and passed once is flaky; one that fails every time is broken, which
 * BLD-2 says. A test of those files that passed first and fails in a rerun
 * is flaky too. A run where every test passed reruns nothing. A failed test
 * whose report names no file of the repo cannot be rerun alone: the others
 * are rerun, and a finding names those tests, never a silent pass.
 *
 * A project without a related command is not rerun: its full suite already
 * ran once at this push. The push and `/zita status` say TST-21 is off there,
 * and never block for it. Each rerun is shuffled with the project's shuffle
 * arguments; without them, it keeps the runner's order and still catches a
 * test that depends on time. Off while no project names its related tests, or
 * while a project it reruns cannot run its tests or does not list its
 * installed folders: the copy would hold none of its packages.
 */
export const flakyTestsCheck: TurnEndCheck = {
  id: "TST-21",
  roles: [],
  stages: PUSH,
  startsFirst: startTests,
  async unavailable(where) {
    const { reran, skipped } = byRelated(where);
    if (reran.length === 0) return skipped.length === 0 ? NO_TEST_COMMAND : settingOff(where.stack, skipped.map(relatedSetting).join(", "));
    const names = new Set(reran.map((project) => project.name));
    // Its first run is the stage's run of every project's tests: each must be able to run.
    const off = await commandsOff(where);
    return off ?? notListed(where.stack, "installed", [...names]);
  },
  async offIn(where) {
    const { reran, skipped } = byRelated(where);
    if (reran.length === 0 || skipped.length === 0) return null;
    return `off in ${skipped.map((project) => project.name).join(", ")}: not set in .zita/${STACK_FILE}: ${skipped.map(relatedSetting).join(", ")}`;
  },
  async run(repo, layout, tools) {
    const { reran } = byRelated(tools);
    const names = new Set(reran.map((project) => project.name));
    const tested = await stageTests(repo, tools);
    const nameless = tested.flatMap(({ project, cases }) =>
      names.has(project.name) ? cases.filter((test) => test.status === "failed" && test.file === null).map((test) => `${test.name} (${project.name})`) : [],
    );
    const notRerun: Found[] =
      nameless.length === 0
        ? []
        : [
            {
              subject: named("failed tests whose file the report does not name"),
              message: `the test report names no file of the repo for ${String(nameless.length)} failed test${nameless.length === 1 ? "" : "s"}, so TST-21 could not rerun them: ${nameless.slice(0, 3).join("; ")}${nameless.length > 3 ? "; …" : ""}. Have the runner name each test's file, from the folder it runs in or one above it`,
              fix: "testing › Isolation and speed",
            },
          ];
    // Each project reruns the files of its own run's failed tests, whatever other project's root holds them.
    const rerun = tested.flatMap(({ project, cases }) => {
      const files = [...new Set(cases.flatMap((test) => (test.status === "failed" && test.file !== null ? [test.file] : [])))];
      return names.has(project.name) && files.length > 0 ? [{ project, files, cases }] : [];
    });
    if (rerun.length === 0) return notRerun;
    // Only the tests of the files rerun are compared.
    const first = rerun.flatMap(({ files, cases }) => cases.filter((test) => test.file !== null && files.includes(test.file)));
    return oneAtATime(tools, "TST-21", () =>
      withScratchTree(tools, async (tree) => {
        const runs: TestCase[][] = [first];
        for (let index = 1; index <= tools.thresholds["flaky-test-reruns"]; index += 1) {
          const cases: TestCase[] = [];
          for (const { project, files } of rerun) {
            const run = await runProject(project, tools, {
              base: tree.base,
              stage: "push",
              repo,
              layout,
              shuffle: true,
              coverage: false,
              files,
              step: `the test command of ${project.name}, TST-21 rerun ${String(index)}, ${String(files.length)} test file${files.length === 1 ? "" : "s"}`,
            });
            if (run !== null) cases.push(...run.cases);
          }
          runs.push(cases);
        }
        return [...flakyTests(runs), ...notRerun];
      }, "TST-21"),
    );
  }
};
