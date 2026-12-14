/**
 * The repo's tests, run with its own test commands (`.zita/stack.json`):
 * BLD-2 (they pass) and TST-8 (the lines the change adds are run by a test).
 * One run of the commands serves both; it is shuffled when TST-20 is applied,
 * and measures coverage when TST-8 is. The results are read from JUnit XML
 * and the coverage from LCOV.
 *
 * A project with `related` runs the tests its changed files affect, at turn
 * end. zita runs no project's full suite: CI does. A project without
 * `related` runs no test here, and the checks say so.
 */
import { measured as measure, named, type Found, type Off, type TurnEndCheck } from "../findings.ts";
import { layoutOf, type Layout } from "../layout.ts";
import { isCodeFile, isSourceFile } from "../report.ts";
import type { Repo } from "../repo.ts";
import type { LineCoverage, TestCase } from "../test-reports.ts";
import { commandsOff, measures, relatedSetting, runProject, testProjects, withoutRelated, writesCoverage, type ProjectRun } from "../test-runner.ts";
import type { Toolbox, Where } from "../toolbox.ts";
import { linesUnreachableByDesign } from "../unreachable.ts";
import { LCOV_PLACEHOLDER, notSet, STACK_FILE } from "../../stack.ts";

/** The changed code whose tests should run, for the gates that run vitest. */
export function changedCode(repo: Repo): string[] {
  return repo.changedFiles.filter((file) => file.kind !== "deleted" && isCodeFile(file.path)).map((file) => file.path);
}

/** Why the checks that run the tests are off here: no test command, or a program missing. */
export function runnerOff(where: Where): Promise<Off | null> {
  return commandsOff(where);
}

/** What one run of the stage's commands gave, each command's own. */
type TestRuns = readonly ProjectRun[];

/** The stage's run of the tests: told once each project's command has started, or has nothing to run, and what all of them gave. */
interface StageTestRun {
  started: Promise<void>;
  runs: Promise<TestRuns>;
}

/** Starts the stage's test commands once per check run, every project side by side; each project's run comes back in the projects' order. */
function stageTestRun(repo: Repo, tools: Toolbox): Promise<StageTestRun> {
  return tools.once("tests", async () => {
    const layout = layoutOf(tools.roles);
    const projects = testProjects(tools).map((project) => {
      const { promise: started, resolve: hasStarted } = Promise.withResolvers<void>();
      // TST-20: tests pass in any order.
      const run = runProject(project, tools, {
        base: tools.base,
        repo,
        layout,
        shuffle: tools.applied.has("TST-20"),
        coverage: tools.applied.has("TST-8"),
        started: hasStarted,
        ...(tools.testFiles === undefined ? {} : { files: tools.testFiles }),
      }).finally(hasStarted);
      return { started, run };
    });
    const runs = Promise.all(projects.map((project) => project.run)).then((all) => all.filter((run): run is ProjectRun => run !== null));
    // Read by the checks when they run; a failure is not left unhandled meanwhile.
    runs.catch(() => undefined);
    return { started: Promise.all(projects.map((project) => project.started)).then(() => undefined), runs };
  });
}

/** The stage's test commands' runs: one per check run, which every check that reads the tests shares. */
export async function stageTests(repo: Repo, tools: Toolbox): Promise<TestRuns> {
  return (await stageTestRun(repo, tools)).runs;
}

/** Starts the stage's test commands, and tells once each has started: the checks that read the tests start them before any other check. */
export async function startTests(repo: Repo, tools: Toolbox): Promise<void> {
  await (await stageTestRun(repo, tools)).started;
}

const casesOf = (runs: TestRuns) => runs.flatMap((run) => run.cases);

/** BLD-2: every test the run reaches passes, and every test file loads. */
export function failedTests(cases: readonly TestCase[]): Found[] {
  return cases.flatMap((test): Found[] => {
    if (test.status !== "failed") return [];
    const message = test.wholeFile ? `this test file failed to run: ${test.failure}` : `test failed: ${test.name}. ${test.failure}`;
    // The test's name; a file that failed to load, by that.
    const subject = test.wholeFile ? named("the file failed to run") : named(test.name);
    return [{ subject, message, ...(test.file === null ? {} : { file: test.file }), fix: "quality-check › Fixing, not passing" }];
  });
}

/**
 * Code a test is expected to run: code that plays a role. Registries only
 * wire things together, and adapters are the seam the tests replace with a
 * fake, so their real side cannot run in a test. Tests are not asked either.
 * No config file is known by its name: one that plays no role is not asked.
 * Code is what zita parses, and any file the coverage report measures.
 */
function mustBeCovered(path: string, layout: Layout, coverage: LineCoverage): boolean {
  return (
    (isSourceFile(path) || coverage.has(path)) &&
    layout.playsAnyRole(path) &&
    !layout.plays(path, "test") &&
    !layout.plays(path, "registry") &&
    !layout.plays(path, "adapter")
  );
}

/** A file of only types has nothing to run, so no test can cover it. */
function hasRuntimeCode(content: string): boolean {
  return /\bfunction\b|\bclass\b|=>|^\s*(export\s+)?(const|let)\s+\w+\s*=/m.test(content);
}

const COVERAGE_FIX = "testing › A test must be able to fail";

/**
 * TST-8: the lines the change adds are run by at least one test. Only the
 * files `measured` says a coverage report speaks for are asked. Lines that
 * cannot run by design are not asked.
 */
export function uncoveredNewLines(repo: Repo, layout: Layout, coverage: LineCoverage, measured: (path: string) => boolean): Found[] {
  return repo.changedFiles
    .filter((file) => file.kind !== "deleted" && measured(file.path) && mustBeCovered(file.path, layout, coverage))
    .flatMap((file): Found[] => {
      const content = repo.read(file.path);
      const lines = coverage.get(file.path);
      if (lines === undefined) {
        return hasRuntimeCode(content ?? "")
          ? [
              {
                subject: named("no test runs this file"),
                message: "no test runs this file. Cover what it does through the front door of the feature that uses it",
                file: file.path,
                fix: COVERAGE_FIX,
              },
            ]
          : [];
      }
      // The end of an exhaustive switch never runs, so no test can cover it.
      const unreachable = content === null ? new Set<number>() : linesUnreachableByDesign(file.path, content);
      const added = new Set(
        repo.addedLines.filter((line) => line.path === file.path && !unreachable.has(line.line)).map((line) => line.line),
      );
      const uncovered = [...lines]
        .filter(([line, hits]) => hits === 0 && added.has(line))
        .map(([line]) => line)
        .toSorted((first, second) => first - second);
      return uncovered.length === 0
        ? []
        : [
            {
              subject: measure("new statements not run", uncovered.length),
              message: `${String(uncovered.length)} new statements are not run by any test (lines ${uncovered.join(", ")}). Add the case that reaches them, or delete them`,
              file: file.path,
              fix: COVERAGE_FIX,
            },
          ];
    });
}

/**
 * Where the tests run in part: the projects that name their tests but not
 * their related tests run none, while another project runs its own. zita runs
 * no full suite: CI does.
 */
export async function testsOffIn(where: Where): Promise<string | null> {
  const without = withoutRelated(where);
  if (without.length === 0 || without.length === testProjects(where).length) return null;
  return `off in ${without.map((project) => project.name).join(", ")}: not set in .zita/${STACK_FILE}: ${without.map(relatedSetting).join(", ")}`;
}

export const testsPassCheck: TurnEndCheck = {
  id: "BLD-2",
  roles: [],
  unavailable: runnerOff,
  offIn: testsOffIn,
  startsFirst: startTests,
  async run(repo, _layout, tools) {
    return failedTests(casesOf(await stageTests(repo, tools)));
  },
};

export const newLinesCoveredCheck: TurnEndCheck = {
  id: "TST-8",
  roles: [],
  unavailable: async (where) => {
    const off = await runnerOff(where);
    if (off !== null) return off;
    const writesLcov = testProjects(where).some((project) => writesCoverage(project.tests.related ?? []));
    return writesLcov ? null : notSet(`projects.<project>.tests.related with ${LCOV_PLACEHOLDER}, where the tests write LCOV coverage`);
  },
  offIn: testsOffIn,
  startsFirst: startTests,
  async run(repo, layout, tools) {
    const measured = (await stageTests(repo, tools)).filter((run) => run.coverage !== null);
    const coverage = new Map(measured.flatMap((run) => [...(run.coverage ?? [])]));
    const speaks = (path: string) => measured.some((run) => measures(run.project, path));
    return uncoveredNewLines(repo, layout, coverage, speaks);
  },
};

/** The checks that read the run of the tests: on the base commit they run only the tests the sorter asks about. */
export const READS_TESTS: ReadonlySet<string> = new Set([testsPassCheck.id, newLinesCoveredCheck.id]);
