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
import type { CheckFinding, TurnEndCheck } from "./findings.ts";
import { layoutOf } from "./layout.ts";
import type { Repo } from "./repo.ts";
import { unmappedRoles, type RoleMap } from "../roles.ts";

/** The checks that run when a turn ends: the ones that need only git and the role map. */
export const TURN_END_CHECKS: readonly TurnEndCheck[] = [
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

/**
 * Where the single-run checks run: when the agent ends a turn, and in the git
 * hooks at commit and push. Commit runs what needs no tests; push and turn end
 * run everything.
 */
export const STAGES = ["turn-end", "commit", "push"] as const;
export type Stage = (typeof STAGES)[number];

/** The checks a stage runs. */
export function checksOf(stage: Stage): readonly TurnEndCheck[] {
  return stage === "commit" ? TURN_END_CHECKS.filter((check) => check.runsTests !== true) : TURN_END_CHECKS;
}

/** What one run of the checks did. */
export interface CheckRun {
  /** The IDs whose check ran. */
  ran: string[];
  /** The applied IDs whose check needs a role no project maps. */
  roleNotMapped: string[];
  findings: CheckFinding[];
}

/** How a finding that says its check did not run begins. */
export const CHECK_FAILED = "the check itself failed, so it did not run";

/** A check that crashes is a blocking finding that says it did not run, never a silent pass. */
function guarded(check: TurnEndCheck, repo: Repo, layout: ReturnType<typeof layoutOf>): CheckFinding[] {
  try {
    return check.run(repo, layout).map((found) => ({ check: check.id, ...found }));
  } catch (error) {
    return [
      {
        check: check.id,
        blocking: true,
        message: `${CHECK_FAILED}: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }
}

/** Runs every check whose ID is `applied` and whose roles are mapped, on `repo`. */
export function runChecks(repo: Repo, roles: RoleMap, applied: ReadonlySet<string>, checks: readonly TurnEndCheck[] = TURN_END_CHECKS): CheckRun {
  const layout = layoutOf(roles);
  const result: CheckRun = { ran: [], roleNotMapped: [], findings: [] };
  for (const check of checks) {
    if (!applied.has(check.id)) continue;
    if (unmappedRoles(roles, check.roles).length > 0) {
      result.roleNotMapped.push(check.id);
      continue;
    }
    result.ran.push(check.id);
    result.findings.push(...guarded(check, repo, layout));
  }
  return result;
}
