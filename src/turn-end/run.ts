import { changeSizeCheck } from "./checks/ctx-1-change-size.ts";
import { vagueFileNamesCheck } from "./checks/des-20-vague-file-names.ts";
import { featureGrowthCheck } from "./checks/fea-10-feature-growth.ts";
import { featureLocalityCheck } from "./checks/fea-2-feature-locality.ts";
import { coreChurnCheck } from "./checks/fea-3-core-churn.ts";
import { knownRolesCheck } from "./checks/fea-8-known-roles.ts";
import { plugInCostCheck } from "./checks/fea-9-plug-in-cost.ts";
import { newDependenciesCheck } from "./checks/prd-18-new-dependencies.ts";
import { suppressionsAddedCheck } from "./checks/sim-4-suppressions-added.ts";
import { frontDoorTestCheck } from "./checks/tst-10-front-door-test.ts";
import { weakenedSuiteCheck } from "./checks/tst-6-weakened-suite.ts";
import { domainHasUnitTestsCheck } from "./checks/tst-9-domain-has-unit-tests.ts";
import { TOOL_CHECKS } from "./checks/tool-checks.ts";
import { GATES } from "../gates/index.ts";
import { named, offOf, type CheckFinding, type GitCheck, type Off, type StackCheck, type StagesHere, type TurnEndCheck } from "./findings.ts";
import { layoutOf } from "./layout.ts";
import type { Repo } from "./repo.ts";
import type { Toolbox, Where } from "./toolbox.ts";
import { unmappedRoles } from "../roles.ts";
import { findCheck } from "../checks.ts";
import type { Unjudged } from "../judged/judge.ts";
import type { BaselineUse } from "./ratchet.ts";

/** The checks that need only git and the role map, and those that also read what the repo's stack lists. */
export const GIT_CHECKS: readonly (GitCheck | StackCheck)[] = [
  changeSizeCheck,
  vagueFileNamesCheck,
  featureGrowthCheck,
  featureLocalityCheck,
  coreChurnCheck,
  knownRolesCheck,
  plugInCostCheck,
  newDependenciesCheck,
  suppressionsAddedCheck,
  frontDoorTestCheck,
  weakenedSuiteCheck,
  domainHasUnitTestsCheck,
];

/** Every single-run check: the git ones, the ones that run a tool, then the gates, most of them at push only. */
export const TURN_END_CHECKS: readonly TurnEndCheck[] = [...GIT_CHECKS, ...TOOL_CHECKS, ...GATES];

/**
 * Where the single-run checks run: when the agent ends a turn, and in the git
 * hooks at commit and push. Commit runs what needs no tests, and scans the
 * staged secrets; the turn end scans the changed files for them instead.
 */
export const STAGES = ["turn-end", "commit", "push"] as const;
export type Stage = (typeof STAGES)[number];

/** The checks a stage runs. */
export function checksOf(stage: Stage): readonly TurnEndCheck[] {
  return TURN_END_CHECKS.filter((check) => check.stages === undefined || check.stages.includes(stage));
}

/** What one run of the checks did. */
export interface CheckRun {
  /** The IDs whose check ran. */
  ran: string[];
  /** The applied IDs whose check needs a role no project maps. */
  roleNotMapped: string[];
  /** The applied IDs whose check cannot run here, such as a missing tool, with the reason. */
  unavailable: { check: string; reason: string }[];
  /** The role-map projects the code scans skipped because they are not TypeScript, and the IDs that turns off there. */
  notTypeScript?: { projects: string[]; checks: string[] };
  /** The Python projects (not TypeScript) skipped by the code scans and judged checks that do not read Python yet, and those IDs. */
  notReadInPython?: { projects: string[]; checks: string[] };
  /** The IDs whose check ran in only some projects, with where it was off and why. */
  partly?: { check: string; reason: string }[];
  findings: CheckFinding[];
  /** The judged checks' candidates left for a later run, by check and why: a judge that cannot answer, or the question limit. */
  unjudged?: Unjudged[];
  /**
   * What the baseline did with the findings: the old ones it took out and
   * counted, and the ones it keeps to be shown. Absent until the engine has
   * sorted the run.
   */
  baseline?: BaselineUse;
}

/** How a finding that says its check did not run begins. */
export const CHECK_FAILED = "the check itself failed, so it did not run";

/** The finding of a check that did not run: always blocking, so a crash is never waved through. */
export function failedFinding(check: string, reason: string): CheckFinding {
  // Named by what it says, not by its reason, which can change between runs.
  return { check, blocking: true, message: `${CHECK_FAILED}: ${reason}`, subject: named(CHECK_FAILED) };
}

/** A check that crashes is a blocking finding that says it did not run, never a silent pass. Each check is a step of the run's progress. */
async function guarded(check: TurnEndCheck, repo: Repo, layout: ReturnType<typeof layoutOf>, tools: Toolbox): Promise<CheckFinding[]> {
  try {
    const step = `${check.id} ${findCheck(check.id)?.name ?? ""}`.trimEnd();
    const found = await tools.progress.step(step, async () => check.run(repo, layout, tools), (each) => each.length);
    // Not blocking until the engine reads the repo's setting for the ID.
    return found.map((each) => ({ check: check.id, blocking: false, ...each }));
  } catch (error) {
    return [failedFinding(check.id, error instanceof Error ? error.message : String(error))];
  }
}

/** Why a check cannot run here, or null. A check whose own test crashes cannot run either. */
async function unavailable(check: TurnEndCheck, where: Where): Promise<Off | null> {
  if (check.unavailable === undefined) return null;
  try {
    const reason = await check.unavailable(where);
    return reason === null ? null : offOf(reason);
  } catch (error) {
    return offOf(`zita could not tell whether it can run: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Where a check runs only in part here, or null. Unsure: it runs everywhere, as far as anyone is told. */
async function offIn(check: TurnEndCheck, where: Where): Promise<string | null> {
  return check.offIn === undefined ? null : check.offIn(where).catch(() => null);
}

/** Whether a check is kept out of `stage` in this repo, though it runs there elsewhere. */
async function keptOut(check: TurnEndCheck, where: Where, stage: Stage): Promise<boolean> {
  if (check.stagesHere === undefined) return false;
  try {
    const here = await check.stagesHere(where);
    return here !== null && !here.stages.includes(stage);
  } catch {
    // Unsure: it runs, and its own run says what is wrong.
    return false;
  }
}

/** What `runChecks` makes of one check before it runs: not applied, a role not mapped, off here and why, kept to other stages, or run, maybe in part. */
type Decision =
  | { kind: "skip" }
  | { kind: "role not mapped" }
  | { kind: "unavailable"; reason: string }
  | { kind: "run"; partly: string | null };

async function decide(check: TurnEndCheck, tools: Toolbox): Promise<Decision> {
  if (!tools.applied.has(check.id)) return { kind: "skip" };
  if (unmappedRoles(tools.roles, check.roles).length > 0) return { kind: "role not mapped" };
  const off = await unavailable(check, tools);
  if (off !== null) return { kind: "unavailable", reason: off.reason };
  if (await keptOut(check, tools, tools.stage)) return { kind: "skip" };
  return { kind: "run", partly: await offIn(check, tools) };
}

/** The checks that need only git and zita's thread: they start last, once the others have started their processes. */
const THREAD_ONLY: ReadonlySet<TurnEndCheck> = new Set(GIT_CHECKS);

/**
 * How long the checks that run a process get to start it before the git
 * checks take this thread: some read git for seconds without letting go.
 */
const PROCESSES_HEAD_START_MS = 1000;

/** The longest the other checks wait for what some start first (`startsFirst`): it only starts processes. */
const STARTS_FIRST_LIMIT_MS = 5000;

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/**
 * Runs every check whose ID is `applied`, whose roles are mapped and that can
 * run here, on `repo`. At the toolbox's stage, a check this repo keeps to other stages
 * does not run, and is not off either. Whether each can run is asked of all
 * at once. The checks run side by side: what some start first (the tests)
 * starts before the rest, then those that start a process (the tests, the
 * scanners, the gates), then, after a head start, the git checks, which hold
 * zita's thread. Their findings come back in the checks' order.
 * `processesStarted` is told once the checks that start a process have had
 * their head start: other work that holds the thread may begin then.
 */
export async function runChecks(
  repo: Repo,
  tools: Toolbox,
  checks: readonly TurnEndCheck[] = TURN_END_CHECKS,
  processesStarted: () => void = () => undefined,
): Promise<CheckRun> {
  const layout = layoutOf(tools.roles);
  const result: CheckRun = { ran: [], roleNotMapped: [], unavailable: [], findings: [] };
  const decisions = await Promise.all(checks.map((check) => decide(check, tools)));
  const toRun: TurnEndCheck[] = [];
  checks.forEach((check, index) => {
    const decision = decisions[index]!;
    switch (decision.kind) {
      case "skip":
        return;
      case "role not mapped":
        result.roleNotMapped.push(check.id);
        return;
      case "unavailable":
        result.unavailable.push({ check: check.id, reason: decision.reason });
        return;
      case "run":
        result.ran.push(check.id);
        if (decision.partly !== null) (result.partly ??= []).push({ check: check.id, reason: decision.partly });
        toRun.push(check);
    }
  });
  const first = toRun.flatMap((check) => (check.startsFirst === undefined ? [] : [check.startsFirst(repo, tools)]));
  if (first.length > 0) await Promise.race([Promise.allSettled(first), delay(STARTS_FIRST_LIMIT_MS)]);
  const running = new Map<TurnEndCheck, Promise<CheckFinding[]>>();
  for (const check of toRun) if (!THREAD_ONLY.has(check)) running.set(check, guarded(check, repo, layout, tools));
  if (running.size > 0) await Promise.race([Promise.allSettled(running.values()), delay(PROCESSES_HEAD_START_MS)]);
  processesStarted();
  for (const check of toRun) if (THREAD_ONLY.has(check)) running.set(check, guarded(check, repo, layout, tools));
  for (const check of toRun) result.findings.push(...(await running.get(check)!));
  return result;
}

/** For `/zita status`: each applied check that cannot run here, with why. */
export async function unavailableChecks(where: Where, checks: readonly TurnEndCheck[] = TURN_END_CHECKS): Promise<Map<string, Off>> {
  const off = new Map<string, Off>();
  for (const check of checks) {
    if (!where.applied.has(check.id)) continue;
    const reason = await unavailable(check, where);
    if (reason !== null) off.set(check.id, reason);
  }
  return off;
}

/** For `/zita status`: each applied check that runs in only some projects here, with where it is off and why. */
export async function partlyChecks(where: Where, checks: readonly TurnEndCheck[] = TURN_END_CHECKS): Promise<Map<string, string>> {
  const partly = new Map<string, string>();
  for (const check of checks) {
    if (!where.applied.has(check.id)) continue;
    const reason = await offIn(check, where);
    if (reason !== null) partly.set(check.id, reason);
  }
  return partly;
}

/** For `/zita status`: each applied check that runs at fewer stages in this repo, with those stages and why. */
export async function narrowedChecks(
  where: Where,
  checks: readonly TurnEndCheck[] = TURN_END_CHECKS,
): Promise<Map<string, StagesHere>> {
  const narrowed = new Map<string, StagesHere>();
  for (const check of checks) {
    if (!where.applied.has(check.id) || check.stagesHere === undefined) continue;
    const here = await check.stagesHere(where).catch(() => null);
    if (here !== null) narrowed.set(check.id, here);
  }
  return narrowed;
}
