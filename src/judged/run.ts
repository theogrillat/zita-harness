/**
 * Runs the judged checks at turn end: each applied check's script finds the
 * candidates in the parsed code, and the judge answers one question about
 * each. They read the same code as the code scans, on the role-map projects
 * that are TypeScript.
 */
import type { CodeLoader } from "../code-scans/run.ts";
import { projectsNotTypeScript } from "../code-scans/typescript.ts";
import type { CodeSettings } from "../config.ts";
import { unmappedRoles, type RoleMap } from "../roles.ts";
import type { CheckFinding } from "../turn-end/findings.ts";
import { layoutOf } from "../turn-end/layout.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { CheckRun } from "../turn-end/run.ts";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../thresholds.ts";
import { featureInSharedCodeCheck } from "./checks/des-19-feature-in-shared-code.ts";
import { replaceDontLayerCheck } from "./checks/des-13-replace-dont-layer.ts";
import { oneWayCheck } from "./checks/fea-11-one-way.ts";
import { reuseWhatExistsCheck } from "./checks/sim-6-reuse-what-exists.ts";
import { type CheckedCandidate, type Court, type JudgedCheck, judgeCandidates } from "./judge.ts";

/** The four judged checks. */
export const JUDGED_CHECKS: readonly JudgedCheck[] = [reuseWhatExistsCheck, replaceDontLayerCheck, oneWayCheck, featureInSharedCodeCheck];

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Runs every judged check whose ID is `applied` and whose roles are mapped.
 * A check whose script crashes, or code that cannot be read, is `failed`: a
 * blocking finding that says it did not run. A judge that cannot answer is
 * not: its candidates are listed in `unjudged` and wait for a later run.
 */
export async function runJudgedChecks(
  repo: Repo,
  roles: RoleMap,
  applied: ReadonlySet<string>,
  settings: CodeSettings,
  court: Court,
  failed: (check: string, reason: string) => CheckFinding,
  load: CodeLoader,
  limits: Thresholds = DEFAULT_THRESHOLDS,
  checks: readonly JudgedCheck[] = JUDGED_CHECKS,
): Promise<CheckRun> {
  const run: CheckRun = { ran: [], roleNotMapped: [], unavailable: [], findings: [], unjudged: [] };
  const toRun = checks
    .filter((check) => applied.has(check.id))
    .filter((check) => {
      const off = unmappedRoles(roles, check.roles).length > 0;
      if (off) run.roleNotMapped.push(check.id);
      return !off;
    });
  if (toRun.length === 0) return run;
  const skipped = projectsNotTypeScript(roles);
  if (skipped.length > 0) run.notTypeScript = { projects: skipped, checks: toRun.map((check) => check.id) };
  if (roles.projects.length > 0 && skipped.length === roles.projects.length) return run;

  run.ran = toRun.map((check) => check.id);
  let code: ReturnType<CodeLoader>;
  try {
    code = load(roles.base, repo.files, layoutOf(roles), settings);
  } catch (error) {
    run.findings = toRun.map((check) => failed(check.id, `the code could not be read (${reasonOf(error)})`));
    return run;
  }
  const candidates: CheckedCandidate[] = [];
  for (const check of toRun) {
    try {
      candidates.push(...check.candidates(code, repo, limits).map((candidate) => ({ ...candidate, check: check.id })));
    } catch (error) {
      run.findings.push(failed(check.id, reasonOf(error)));
    }
  }
  const judged = await judgeCandidates(candidates, court, limits["judged-questions-max"]);
  run.findings.push(...judged.findings);
  run.unjudged = judged.unjudged;
  return run;
}
