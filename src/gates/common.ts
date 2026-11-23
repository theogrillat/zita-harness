/**
 * What the push gates share: the parsed working tree, the repo's test runner
 * run in a copy, and a queue so the slow gates run one after the other.
 */
import { join, relative } from "node:path";
import { type Code, loadCode } from "../code-scans/code.ts";
import { NO_RUNNER, runnerOf, TestResultsSchema, type TestResults } from "../turn-end/checks/tests.ts";
import { layoutOf } from "../turn-end/layout.ts";
import { readReportFile } from "../turn-end/report.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Toolbox, Where } from "../turn-end/toolbox.ts";
import { locateInRepo } from "../tools.ts";
import type { ScratchTree } from "./scratch-tree.ts";

/** The only stage the gates run at. */
export const PUSH = ["push"] as const;

/** The working tree's code, parsed once per run for every gate that reads it. Read only: no gate changes it. */
export function workingCode(repo: Repo, tools: Toolbox): Promise<Code> {
  return tools.once("gates:code", () => Promise.resolve(loadCode(tools.base, repo.files, layoutOf(tools.roles), tools.settings)));
}

const queues = new WeakMap<Toolbox, Promise<unknown>>();

/**
 * Runs `job` once the slow gates queued before it on this run have ended.
 * Each one plants bugs or reruns the tests: side by side, they would slow
 * each other down, and a test that depends on time would flake.
 */
export function oneAtATime<T>(tools: Toolbox, job: () => Promise<T>): Promise<T> {
  const previous = queues.get(tools) ?? Promise.resolve();
  const next = previous.then(job, job);
  queues.set(
    tools,
    next.catch(() => undefined),
  );
  return next;
}

/** One test and how it ended, with its file relative to the folder holding `.zita/`. */
export interface TestOutcome {
  file: string;
  name: string;
  status: string;
  failure: string;
}

/** The results as a flat list of tests. */
export function outcomes(results: TestResults, base: string): TestOutcome[] {
  return results.testResults.flatMap((file) =>
    file.assertionResults.map((test) => ({
      file: relative(base, file.name).split("\\").join("/"),
      name: test.fullName,
      status: test.status,
      failure: test.failureMessages[0]?.split("\n")[0] ?? "no failure message",
    })),
  );
}

/**
 * Runs the repo's vitest in a copy of the tree, from the copy of the folder
 * holding `.zita/`, and reads its results. The report goes to the run's
 * scratch folder under `name`. A run that writes no report has crashed, and
 * the gate says it did not run.
 */
export async function runVitestIn(tree: ScratchTree, tools: Toolbox, args: readonly string[], name: string): Promise<TestOutcome[]> {
  const vitest = await locateInRepo("vitest", tree.base, tree.root);
  if (vitest === null) throw new Error("the copy of the tree has no vitest");
  const resultsFile = join(tools.scratch, `${name}.json`);
  const run = await tools.exec(vitest, [...args, "--passWithNoTests", "--reporter=json", `--outputFile=${resultsFile}`], tree.base);
  const results = await readReportFile("vitest", resultsFile, TestResultsSchema, run.error ?? (run.stderr || run.stdout));
  return outcomes(results, tree.base);
}

/** Why a gate that runs the tests cannot run here, or null. */
export async function noRunner(where: Where): Promise<string | null> {
  return (await runnerOf(where)) === null ? NO_RUNNER : null;
}
