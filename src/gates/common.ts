/**
 * What the push gates share: the parsed working tree, the repo's test runner
 * run in a copy, and a queue so the slow gates run one after the other.
 */
import { join } from "node:path";
import { type Code, loadCode } from "../code-scans/code.ts";
import type { Off } from "../turn-end/findings.ts";
import { layoutOf } from "../turn-end/layout.ts";
import type { Repo } from "../turn-end/repo.ts";
import { readJUnit, type TestCase } from "../turn-end/test-reports.ts";
import { readWritten } from "../turn-end/test-runner.ts";
import type { Toolbox, Where } from "../turn-end/toolbox.ts";
import { notListed, readProjects } from "../stack.ts";
import { describeDuration } from "../progress.ts";
import { locateInRepo } from "../tools.ts";
import type { ScratchTree } from "./scratch-tree.ts";

/** The stage the slow gates run at, and nowhere else. */
export const PUSH = ["push"] as const;

/** The stages TST-1 and the history gates run at. */
export const TURN_END_AND_PUSH = ["turn-end", "push"] as const;

/** The working tree's code, parsed once per run for every gate that reads it. Read only: no gate changes it. */
export function workingCode(repo: Repo, tools: Toolbox): Promise<Code> {
  return tools.once("gates:code", () => Promise.resolve(loadCode(tools.base, repo.files, layoutOf(tools.roles), tools.settings)));
}

const queues = new WeakMap<Toolbox, Promise<unknown>>();

/**
 * Runs `job` once the slow gates queued before it on this run have ended.
 * Each one plants bugs or reruns the tests: side by side, they would slow
 * each other down, and a test that depends on time would flake. `name` is
 * the job's step: it starts when the job's turn comes, and says how long it
 * waited for it.
 */
export function oneAtATime<T>(tools: Toolbox, name: string, job: () => Promise<T>): Promise<T> {
  const previous = queues.get(tools) ?? Promise.resolve();
  const queued = Date.now();
  const turn = () => tools.progress.step(`${name}, after ${describeDuration(Date.now() - queued)} in the gate queue`, job);
  const next = previous.then(turn, turn);
  queues.set(
    tools,
    next.catch(() => undefined),
  );
  return next;
}

/**
 * Runs the repo's vitest in a copy of the tree, from the copy of the folder
 * holding `.zita/`, and reads its JUnit results. The report goes to the run's
 * scratch folder under `name`. A run that writes no report has crashed, and
 * the gate says it did not run.
 */
export async function runVitestIn(tree: ScratchTree, tools: Toolbox, args: readonly string[], name: string, files: readonly string[]): Promise<TestCase[]> {
  const vitest = await locateInRepo("vitest", tree.base, tree.root);
  if (vitest === null) throw new Error("the copy of the tree has no vitest");
  const resultsFile = join(tools.scratch, `${name}.junit.xml`);
  const run = await tools.progress.step(`vitest, ${name}`, () =>
    tools.exec(vitest, [...args, "--passWithNoTests", "--reporter=junit", `--outputFile.junit=${resultsFile}`], tree.base),
  );
  return readJUnit("vitest", await readWritten(resultsFile, "vitest", "JUnit XML", run), files, tree.base);
}

/**
 * Why a gate cannot work on a copy of the tree, or null: a project the stack
 * reads, or every project, does not say where its packages are installed
 * (`projects.<p>.installed`), so the copy would hold none of them and every
 * test in it would fail. Nothing is looked for by name.
 */
export function noInstalled(where: Pick<Where, "stack" | "roles">): Off | null {
  return notListed(where.stack, "installed", readProjects(where.stack, where.roles));
}

/**
 * Why a gate that runs the tests with vitest, on a copy of the tree, cannot
 * run here, or null. These gates do not read the stack's test commands yet:
 * they run the repo's `node_modules/.bin/vitest`, and are off, not missing a
 * tool, without one. With one, they need the copy's installed folders.
 */
export async function noRunner(where: Where): Promise<Off | null> {
  if ((await locateInRepo("vitest", where.base, where.gitRoot)) !== null) return noInstalled(where);
  return {
    tag: "vitest only for now",
    reason: "this check runs the repo's node_modules/.bin/vitest, the only runner it reads for now, and finds none: it does not read .zita/stack.json yet",
  };
}
