/**
 * Runs the repo's test commands, as `.zita/stack.json` gives them per
 * project, and reads what each wrote: JUnit XML for the results, LCOV for the
 * coverage. zita names no test runner: everything about one is the repo's.
 *
 * A project with `related` runs the tests its changed files affect, at turn
 * end. zita never runs a project's full suite (`command`): CI does.
 */
import { mkdtemp, readFile } from "node:fs/promises";
import { join, posix, resolve } from "node:path";
import { CHANGED_ABSOLUTE_PLACEHOLDER, CHANGED_PLACEHOLDER, isChangedPlaceholder, JUNIT_PLACEHOLDER, LCOV_PLACEHOLDER, notSet, REPORTS_PLACEHOLDER, settingOff, STACK_FILE, type ProjectTests, type Stack } from "../stack.ts";
import { locateCommandProgram, type ToolRun } from "../tools.ts";
import { TOOL_MISSING, type Off } from "./findings.ts";
import type { Layout } from "./layout.ts";
import { printedBy } from "./report.ts";
import type { Repo } from "./repo.ts";
import type { RoleMap } from "../roles.ts";
import { readJUnit, readLcov, type LineCoverage, type TestCase } from "./test-reports.ts";
import type { Toolbox } from "./toolbox.ts";
import { passedTimeLimit, timeLimitMs } from "../thresholds.ts";

/** The time limit on one run of a project's test command. */
const TEST_LIMIT = "test-command-seconds-max";


/** A project whose tests zita can run: its name and root from the role map, its commands from the stack. */
export interface TestProject {
  name: string;
  /** Relative to the folder holding `.zita/`. */
  root: string;
  tests: ProjectTests;
}

/** The role-map projects whose stack names their tests. */
export function testProjects(where: { stack: Stack; roles: RoleMap }): TestProject[] {
  return where.roles.projects.flatMap((project) => {
    const tests = where.stack.projects.get(project.name)?.tests ?? null;
    return tests === null ? [] : [{ name: project.name, root: project.root, tests }];
  });
}

/** Why the checks that run the tests are off in a repo whose stack names no test command. */
export const NO_TEST_COMMAND: Off = notSet("projects.<project>.tests");

/** The arguments a project runs its tests with: `related`, or none when it names no related tests. */
export const commandOf = (tests: ProjectTests): readonly string[] | null => tests.related ?? null;

/** The projects that name their tests but not their related tests: zita runs none of their tests. */
export const withoutRelated = (where: { stack: Stack; roles: RoleMap }): TestProject[] =>
  testProjects(where).filter((project) => commandOf(project.tests) === null);

/** The setting a project without related tests needs, as a person writes it. */
export const relatedSetting = (project: TestProject) => `projects.${project.name}.tests.related`;

/** A project's root, in the form the repo's paths use. */
const rootOf = (project: TestProject) => posix.normalize(project.root.split("\\").join("/")).replace(/\/$/, "");

/** `path`, relative to the folder holding `.zita/`, from the project's root; null when it is outside it. */
function within(project: TestProject, path: string): string | null {
  const root = rootOf(project);
  if (root === ".") return path;
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
}

/** A path from the project's root, back to one from the folder holding `.zita/`. */
const fromRoot = (project: TestProject, path: string) => (rootOf(project) === "." ? path : `${rootOf(project)}/${path}`);

/** Whether a project's coverage speaks for a file: the file is under its root. */
export const measures = (project: TestProject, path: string) => within(project, path) !== null;

/** The program of a command: a path from the project's root when it has a `/`, else looked for on PATH. What is wrong when it cannot run. */
export async function locateProgram(base: string, project: TestProject, args: readonly string[], env: NodeJS.ProcessEnv): Promise<{ path: string } | { missing: string }> {
  const named = args[0] ?? "";
  const program = await locateCommandProgram(resolve(base, project.root), named, env);
  return "path" in program ? program : { missing: `the test command of ${project.name}: its program ${named} is not found ${program.notFound}` };
}

/** Why the tests cannot run here: none is set, none names its related tests, or a program is missing. Null when every one can. */
export async function commandsOff(where: { base: string; stack: Stack; roles: RoleMap; env: NodeJS.ProcessEnv }): Promise<Off | null> {
  const { base, env } = where;
  const projects = testProjects(where);
  if (projects.length === 0) return NO_TEST_COMMAND;
  const running = projects.flatMap((project) => {
    const args = commandOf(project.tests);
    return args === null ? [] : [{ project, args }];
  });
  // zita runs no full suite: with no related tests anywhere, the checks that read the tests are off.
  if (running.length === 0) return settingOff(where.stack, projects.map(relatedSetting).join(", "));
  for (const { project, args } of running) {
    const program = await locateProgram(base, project, args, env);
    if ("missing" in program) return { tag: TOOL_MISSING, reason: `${program.missing}. Install it, or fix it in .zita/${STACK_FILE}` };
  }
  return null;
}

/** Whether a command can write LCOV: it names `{lcov}`, or the reports folder, where a runner may write `lcov.info`. */
export const writesCoverage = (args: readonly string[]) => args.some((arg) => arg.includes(LCOV_PLACEHOLDER) || arg.includes(REPORTS_PLACEHOLDER));

/** The LCOV report a run wrote, or null when its command does not write one. */
async function readCoverage(args: readonly string[], file: string, name: string, run: ToolRun): Promise<string | null> {
  if (args.some((arg) => arg.includes(LCOV_PLACEHOLDER))) return readWritten(file, name, "LCOV", run);
  if (!writesCoverage(args)) return null;
  return readFile(file, "utf8").catch(() => null);
}

/** A report a runner wrote. A missing one means it crashed: this throws with what it printed. */
export async function readWritten(file: string, runner: string, report: string, run: ToolRun): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch {
    throw new Error(`${runner} wrote no ${report} report: ${printedBy(run)}`);
  }
}

/** What one project's run gave, its paths relative to the folder holding `.zita/`. */
export interface ProjectRun {
  project: TestProject;
  cases: TestCase[];
  /** The lines that ran, or null when the command writes no LCOV or coverage was not asked for. */
  coverage: LineCoverage | null;
}

/** The changed files under the project's root that still exist and play a role, relative to its root. */
function changedUnder(project: TestProject, repo: Repo, layout: Layout): string[] {
  return repo.changedFiles.flatMap((file) => {
    if (file.kind === "deleted" || !layout.playsAnyRole(file.path)) return [];
    const path = within(project, file.path);
    return path === null ? [] : [path];
  });
}

/**
 * Runs one project's related tests, from its root under `base` (the working
 * tree, or a copy of it), and reads its reports. Null when it runs nothing:
 * no `related`, or no changed file under its root. A run that writes no
 * report has crashed: this throws, and the check says it did not run.
 */
export async function runProject(
  project: TestProject,
  tools: Toolbox,
  options: {
    base: string;
    repo: Repo;
    layout: Layout;
    shuffle: boolean;
    coverage: boolean;
    /** The files `{changed}` stands for, from the folder holding `.zita/`, in place of the change's: the run on the base commit gives those the sorter asks about. */
    files?: readonly string[];
    /** Told once its command has started. */
    started?: () => void;
  },
): Promise<ProjectRun | null> {
  const args = commandOf(project.tests);
  if (args === null) return null;
  const changed = options.files === undefined ? changedUnder(project, options.repo, options.layout) : options.files.flatMap((path) => within(project, path) ?? []);
  if (args.some(isChangedPlaceholder) && changed.length === 0) return null;
  // A copy of the tree holds only what git lists: a program in an ignored folder (a virtual environment, say) is found in the working tree.
  let program = await locateProgram(options.base, project, args, tools.env);
  if ("missing" in program && options.base !== tools.base) program = await locateProgram(tools.base, project, args, tools.env);
  if ("missing" in program) throw new Error(program.missing);
  const reports = await mkdtemp(join(tools.scratch, "reports-"));
  const junit = join(reports, "junit.xml");
  const lcov = join(reports, "lcov.info");
  const cwd = resolve(options.base, project.root);
  const filled = [
    ...args.slice(1).flatMap((arg) =>
      arg === CHANGED_PLACEHOLDER
        ? changed
        : arg === CHANGED_ABSOLUTE_PLACEHOLDER
          ? changed.map((path) => resolve(cwd, path))
          : [arg.replaceAll(JUNIT_PLACEHOLDER, junit).replaceAll(LCOV_PLACEHOLDER, lcov).replaceAll(REPORTS_PLACEHOLDER, reports)],
    ),
    ...(options.shuffle ? (project.tests.shuffle ?? []) : []),
  ];
  const command = `the test command of ${project.name}`;
  const run = await tools.progress.step(command, async () => {
    const running = tools.exec(program.path, filled, cwd, timeLimitMs(tools.thresholds, TEST_LIMIT));
    options.started?.();
    const ran = await running;
    // A run that passed its limit was stopped: its reports say nothing, and its checks did not run.
    if (ran.timedOut === true) throw new Error(passedTimeLimit(`${command} (${args.join(" ")})`, TEST_LIMIT, tools.thresholds));
    return ran;
  });
  const name = `the tests of ${project.name}`;
  const here = options.repo.files.flatMap((path) => within(project, path) ?? []);
  const cases = readJUnit(name, await readWritten(junit, name, "JUnit XML", run), here, cwd).map((test) =>
    test.file === null ? test : { ...test, file: fromRoot(project, test.file) },
  );
  // Coverage is read only when a check asks for it. A command that names {lcov} must write it; one that only
  // names {reports} may: a folder with no lcov.info is a run with no coverage.
  const coverage = options.coverage ? await readCoverage(args, lcov, name, run) : null;
  const lines = coverage === null ? null : readLcov(name, coverage, cwd, here);
  return { project, cases, coverage: lines === null ? null : new Map([...lines].map(([path, hits]) => [fromRoot(project, path), hits])) };
}
