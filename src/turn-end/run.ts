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
import type { CheckFinding, GitCheck, TurnEndCheck } from "./findings.ts";
import { layoutOf } from "./layout.ts";
import type { Repo } from "./repo.ts";
import type { Toolbox, Where } from "./toolbox.ts";
import { unmappedRoles } from "../roles.ts";
import type { Unjudged } from "../judged/judge.ts";

/** The checks that need only git and the role map. */
export const GIT_CHECKS: readonly GitCheck[] = [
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

/** Every single-run check: the git ones, the ones that run a tool, then the gates that run at push only. */
export const TURN_END_CHECKS: readonly TurnEndCheck[] = [...GIT_CHECKS, ...TOOL_CHECKS, ...GATES];

/**
 * Where the single-run checks run: when the agent ends a turn, and in the git
 * hooks at commit and push. Commit runs what needs no tests, and is the only
 * stage that scans the staged secrets.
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
  findings: CheckFinding[];
  /** The judged checks' candidates left for a later run, by check and why: a judge that cannot answer, or the question limit. */
  unjudged?: Unjudged[];
}

/** How a finding that says its check did not run begins. */
export const CHECK_FAILED = "the check itself failed, so it did not run";

/** The finding of a check that did not run: always blocking, so a crash is never waved through. */
export function failedFinding(check: string, reason: string): CheckFinding {
  return { check, blocking: true, message: `${CHECK_FAILED}: ${reason}` };
}

/** A check that crashes is a blocking finding that says it did not run, never a silent pass. */
async function guarded(check: TurnEndCheck, repo: Repo, layout: ReturnType<typeof layoutOf>, tools: Toolbox): Promise<CheckFinding[]> {
  try {
    return (await check.run(repo, layout, tools)).map((found) => ({ check: check.id, ...found }));
  } catch (error) {
    return [failedFinding(check.id, error instanceof Error ? error.message : String(error))];
  }
}

/** Why a check cannot run here, or null. A check whose own test crashes cannot run either. */
async function unavailable(check: TurnEndCheck, where: Where): Promise<string | null> {
  if (check.unavailable === undefined) return null;
  try {
    return await check.unavailable(where);
  } catch (error) {
    return `zita could not tell whether it can run: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * Runs every check whose ID is `applied`, whose roles are mapped and that can
 * run here, on `repo`. The checks run side by side; their findings come back
 * in the checks' order.
 */
export async function runChecks(repo: Repo, tools: Toolbox, checks: readonly TurnEndCheck[] = TURN_END_CHECKS): Promise<CheckRun> {
  const { roles, applied } = tools;
  const layout = layoutOf(roles);
  const result: CheckRun = { ran: [], roleNotMapped: [], unavailable: [], findings: [] };
  const running: Promise<CheckFinding[]>[] = [];
  for (const check of checks) {
    if (!applied.has(check.id)) continue;
    if (unmappedRoles(roles, check.roles).length > 0) {
      result.roleNotMapped.push(check.id);
      continue;
    }
    const reason = await unavailable(check, tools);
    if (reason !== null) {
      result.unavailable.push({ check: check.id, reason });
      continue;
    }
    result.ran.push(check.id);
    running.push(guarded(check, repo, layout, tools));
  }
  for (const findings of await Promise.all(running)) result.findings.push(...findings);
  return result;
}

/** For `/zita status`: each applied check that cannot run here, with the reason, such as a missing tool. */
export async function unavailableChecks(where: Where, checks: readonly TurnEndCheck[] = TURN_END_CHECKS): Promise<Map<string, string>> {
  const off = new Map<string, string>();
  for (const check of checks) {
    if (!where.applied.has(check.id)) continue;
    const reason = await unavailable(check, where);
    if (reason !== null) off.set(check.id, reason);
  }
  return off;
}
