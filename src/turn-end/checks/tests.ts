/**
 * The tests the change affects, run with the repo's own test runner and
 * config: BLD-2 (they pass), TST-8 (the lines the change adds are run by a
 * test) and TST-19 (how long they took). One run serves the three; it is
 * shuffled when TST-20 is applied, and measures coverage when TST-8 is.
 * The runner is vitest, the one zita reads today.
 */
import { realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import type { Found, TurnEndCheck } from "../findings.ts";
import type { Layout } from "../layout.ts";
import { isCodeFile, readReport, readReportFile } from "../report.ts";
import type { Repo } from "../repo.ts";
import type { Toolbox, Where } from "../toolbox.ts";
import { linesUnreachableByDesign } from "../unreachable.ts";
import { locateInRepo, locatePackageInRepo } from "../../tools.ts";

const COVERAGE_PROVIDER = "@vitest/coverage-v8";

export const TestResultsSchema = z.looseObject({
  testResults: z.array(
    z.looseObject({
      name: z.string(),
      status: z.string(),
      message: z.string().optional(),
      assertionResults: z.array(
        z.looseObject({
          fullName: z.string(),
          status: z.string(),
          duration: z.number().nullish(),
          failureMessages: z.array(z.string()).default([]),
        }),
      ),
    }),
  ),
});
/** What vitest's JSON reporter writes: per test file, each test and how it ended. */
export type TestResults = z.infer<typeof TestResultsSchema>;

const LineSchema = z.looseObject({ line: z.number() });
const CoverageSchema = z.record(
  z.string(),
  z.looseObject({
    statementMap: z.record(z.string(), z.looseObject({ start: LineSchema, end: LineSchema })),
    s: z.record(z.string(), z.number()),
  }),
);
/** Istanbul's coverage map: per absolute file path, each statement and how often it ran. */
export type Coverage = z.infer<typeof CoverageSchema>;

export function readTestResults(text: string): TestResults {
  return readReport("vitest", text, TestResultsSchema);
}

export function readCoverage(text: string): Coverage {
  return readReport("vitest coverage", text, CoverageSchema);
}

/** One run of the affected tests, shared by the checks that read it. */
interface TestRun {
  /** The folder the runner ran in; the results name files under it. */
  root: string;
  results: TestResults;
  /** The coverage map, or null when coverage was not asked for. */
  coverage: Coverage | null;
}

export const NO_RUNNER = "the repo has no vitest installed, so its tests cannot run here. zita runs the tests with vitest only for now; install the repo's dependencies";

export async function runnerOf(where: Where): Promise<string | null> {
  return locateInRepo("vitest", where.base, where.gitRoot);
}

async function hasCoverage(where: Where): Promise<boolean> {
  return (await locatePackageInRepo(COVERAGE_PROVIDER, where.base, where.gitRoot)) !== null;
}

/** The changed code whose tests should run. */
export function changedCode(repo: Repo): string[] {
  return repo.changedFiles.filter((file) => file.kind !== "deleted" && isCodeFile(file.path)).map((file) => file.path);
}

/** Runs the tests the change affects, once per check run. Null when the change touches no code. */
function affectedTests(repo: Repo, tools: Toolbox): Promise<TestRun | null> {
  return tools.once("vitest", async () => {
    const changed = changedCode(repo);
    const vitest = await runnerOf(tools);
    if (changed.length === 0 || vitest === null) return null;
    const resultsFile = join(tools.scratch, "vitest.json");
    const coverageDir = join(tools.scratch, "coverage");
    const withCoverage = tools.applied.has("TST-8") && (await hasCoverage(tools));
    const run = await tools.exec(
      vitest,
      [
        "related",
        "--run",
        ...changed,
        "--passWithNoTests",
        "--reporter=json",
        `--outputFile=${resultsFile}`,
        // TST-20: tests pass in any order.
        ...(tools.applied.has("TST-20") ? ["--sequence.shuffle"] : []),
        ...(withCoverage
          ? [
              "--coverage.enabled",
              "--coverage.provider=v8",
              "--coverage.reporter=json",
              // Without it vitest writes no coverage when a test fails, and every changed file would look untested.
              "--coverage.reportOnFailure",
              `--coverage.reportsDirectory=${coverageDir}`,
            ]
          : []),
      ],
      tools.base,
    );
    const crashed = run.error ?? (run.stderr || run.stdout);
    const results = await readReportFile("vitest", resultsFile, TestResultsSchema, crashed);
    const coverage = withCoverage
      ? await readReportFile("vitest coverage", join(coverageDir, "coverage-final.json"), CoverageSchema, crashed)
      : null;
    return { root: tools.base, results, coverage };
  });
}

const firstLine = (text: string | undefined) => text?.split("\n").find((line) => line.trim() !== "")?.trim() ?? "no failure message";

/** BLD-2: every test the change affects passes, and every test file loads. */
export function failedTests(results: TestResults, root: string): Found[] {
  return results.testResults.flatMap((file): Found[] => {
    const path = relative(root, file.name);
    const failed = file.assertionResults.filter((test) => test.status === "failed");
    if (failed.length === 0 && file.status === "failed")
      return [{ blocking: true, message: `this test file failed to run: ${firstLine(file.message)}`, file: path, fix: "quality-check › Fixing, not passing" }];
    return failed.map((test) => ({
      blocking: true,
      message: `test failed: ${test.fullName}. ${firstLine(test.failureMessages[0])}`,
      file: path,
      fix: "quality-check › Fixing, not passing",
    }));
  });
}

/**
 * Code a test is expected to run: code that plays a role. Registries only
 * wire things together, and adapters are the seam the tests replace with a
 * fake, so their real side cannot run in a test. Tests and config files are
 * not asked either.
 */
function mustBeCovered(path: string, layout: Layout): boolean {
  return (
    isCodeFile(path) &&
    !/(^|\/)[^/]+\.config\.[^/]+$/.test(path) &&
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

/** The coverage map keyed by paths relative to `root`, however the runner spelled the absolute path. */
function coverageByPath(coverage: Coverage, root: string): Map<string, Coverage[string]> {
  const roots = new Set([resolve(root)]);
  try {
    roots.add(realpathSync(root));
  } catch {
    // A root that does not exist has no real path.
  }
  const byPath = new Map<string, Coverage[string]>();
  for (const [file, fileCoverage] of Object.entries(coverage)) {
    for (const base of roots) {
      const path = relative(base, file);
      if (!path.startsWith("..")) byPath.set(path.split("\\").join("/"), fileCoverage);
    }
  }
  return byPath;
}

const COVERAGE_FIX = "testing › A test must be able to fail";

/** TST-8: the lines the change adds are run by at least one test. Lines that cannot run by design are not asked. */
export function uncoveredNewLines(repo: Repo, layout: Layout, coverage: Coverage, root: string): Found[] {
  const byPath = coverageByPath(coverage, root);
  return repo.changedFiles
    .filter((file) => file.kind !== "deleted" && mustBeCovered(file.path, layout))
    .flatMap((file): Found[] => {
      const content = repo.read(file.path);
      const fileCoverage = byPath.get(file.path);
      if (fileCoverage === undefined) {
        return hasRuntimeCode(content ?? "")
          ? [
              {
                blocking: true,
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
      const uncovered = Object.entries(fileCoverage.statementMap)
        .filter(([id]) => fileCoverage.s[id] === 0)
        .map(([, statement]) => statement.start.line)
        .filter((line) => added.has(line));
      return uncovered.length === 0
        ? []
        : [
            {
              blocking: true,
              message: `${String(uncovered.length)} new statements are not run by any test (lines ${uncovered.join(", ")}). Add the case that reaches them, or delete them`,
              file: file.path,
              fix: COVERAGE_FIX,
            },
          ];
    });
}

/** TST-19: how long the affected tests took, so slow ones show up in the log. */
export function testTimings(results: TestResults): Found[] {
  const tests = results.testResults.flatMap((file) => file.assertionResults);
  const [slowest] = tests.toSorted((first, second) => (second.duration ?? 0) - (first.duration ?? 0));
  if (slowest === undefined) return [];
  const total = tests.reduce((sum, test) => sum + (test.duration ?? 0), 0);
  return [
    {
      blocking: false,
      message: `${String(tests.length)} tests ran in ${String(Math.round(total))} ms; slowest: ${slowest.fullName} (${String(Math.round(slowest.duration ?? 0))} ms)`,
    },
  ];
}

/** The stages that run tests: never the commit, which must stay fast. */
const TEST_STAGES = ["turn-end", "push"] as const;

export const testsPassCheck: TurnEndCheck = {
  id: "BLD-2",
  roles: [],
  stages: TEST_STAGES,
  unavailable: async (where) => ((await runnerOf(where)) === null ? NO_RUNNER : null),
  async run(repo, _layout, tools) {
    const run = await affectedTests(repo, tools);
    return run === null ? [] : failedTests(run.results, run.root);
  },
};

export const newLinesCoveredCheck: TurnEndCheck = {
  id: "TST-8",
  roles: [],
  stages: TEST_STAGES,
  unavailable: async (where) => {
    if ((await runnerOf(where)) === null) return NO_RUNNER;
    return (await hasCoverage(where))
      ? null
      : `the repo has no ${COVERAGE_PROVIDER} installed, so vitest cannot measure coverage. Install: add ${COVERAGE_PROVIDER} to the repo's dev dependencies`;
  },
  async run(repo, layout, tools) {
    const run = await affectedTests(repo, tools);
    if (run === null) return [];
    if (run.coverage === null) throw new Error("vitest ran without coverage");
    return uncoveredNewLines(repo, layout, run.coverage, run.root);
  },
};

export const testTimingsCheck: TurnEndCheck = {
  id: "TST-19",
  roles: [],
  stages: TEST_STAGES,
  unavailable: async (where) => ((await runnerOf(where)) === null ? NO_RUNNER : null),
  async run(repo, _layout, tools) {
    const run = await affectedTests(repo, tools);
    return run === null ? [] : testTimings(run.results);
  },
};
