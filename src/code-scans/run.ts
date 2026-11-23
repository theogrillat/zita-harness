/**
 * The code scans: the checks that read the parsed code. They run when a turn
 * ends, at commit and at push, on the role-map projects that are TypeScript.
 * The code is parsed once per run and shared by every scan.
 */
import type { CodeSettings } from "../config.ts";
import { unmappedRoles, type RoleMap } from "../roles.ts";
import type { CheckFinding } from "../turn-end/findings.ts";
import { layoutOf, type Layout } from "../turn-end/layout.ts";
import type { Repo } from "../turn-end/repo.ts";
import { type Code, type CodeScan, loadCode } from "./code.ts";
import { stateCardinalityScan } from "./scans/dat-1-state-cardinality.ts";
import { oneHomePerFormatScan } from "./scans/des-12-one-home-per-format.ts";
import { classCohesionScan } from "./scans/des-14-class-cohesion.ts";
import { smallInterfacesScan } from "./scans/des-18-small-interfaces.ts";
import { interfaceCostScan } from "./scans/des-2-interface-cost.ts";
import { passThroughClassesScan } from "./scans/des-3-pass-through-classes.ts";
import { passThroughValuesScan } from "./scans/des-4-pass-through-values.ts";
import { layersThatAddNothingScan } from "./scans/des-5-layers-that-add-nothing.ts";
import { commonCaseSimpleScan } from "./scans/des-6-common-case-simple.ts";
import { repeatedGuardsScan } from "./scans/des-7-repeated-guards.ts";
import { featureEnvyScan } from "./scans/sim-12-feature-envy.ts";
import { builtForTodayScan } from "./scans/sim-2-built-for-today.ts";
import { extractedTooEarlyScan } from "./scans/sim-3-extracted-too-early.ts";
import { dataClumpsScan } from "./scans/sim-8-data-clumps.ts";
import { tooComplexToTestScan } from "./scans/tst-11-too-complex-to-test.ts";
import { smallTestsScan } from "./scans/tst-13-small-tests.ts";
import { outputsNotCallsScan } from "./scans/tst-14-outputs-not-calls.ts";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../thresholds.ts";
import { projectsNotTypeScript } from "./typescript.ts";

/** Every code scan: design, simplicity, state and tests. */
export const CODE_SCANS: readonly CodeScan[] = [
  stateCardinalityScan,
  interfaceCostScan,
  passThroughClassesScan,
  passThroughValuesScan,
  layersThatAddNothingScan,
  commonCaseSimpleScan,
  repeatedGuardsScan,
  oneHomePerFormatScan,
  classCohesionScan,
  smallInterfacesScan,
  builtForTodayScan,
  extractedTooEarlyScan,
  dataClumpsScan,
  featureEnvyScan,
  tooComplexToTestScan,
  smallTestsScan,
  outputsNotCallsScan,
];

/**
 * Where the code comes from. A run parses it from disk; a session that already
 * holds a typed program can hand over its own.
 */
export type CodeLoader = (base: string, files: readonly string[], layout: Layout, settings: CodeSettings) => Code;

/** What one run of the code scans did. */
export interface CodeRun {
  /** The IDs whose scan ran. */
  ran: string[];
  /** The applied IDs whose scan needs a role no project maps. */
  roleNotMapped: string[];
  /** The role-map projects the scans skipped because they are not TypeScript, and the IDs that turns off there. */
  notTypeScript: { projects: string[]; checks: string[] };
  findings: CheckFinding[];
}

/**
 * Runs every code scan whose ID is `applied` and whose roles are mapped, on
 * the TypeScript projects of the role map. `failed` makes the finding of a
 * scan that crashed, or could not run because the code could not be read.
 * `limits` are the numbers the scans judge by.
 */
export function runCodeScans(
  repo: Repo,
  roles: RoleMap,
  applied: ReadonlySet<string>,
  settings: CodeSettings,
  failed: (check: string, reason: string) => CheckFinding,
  load: CodeLoader = loadCode,
  limits: Thresholds = DEFAULT_THRESHOLDS,
): CodeRun {
  const run: CodeRun = { ran: [], roleNotMapped: [], notTypeScript: { projects: [], checks: [] }, findings: [] };
  const scans = CODE_SCANS.filter((scan) => applied.has(scan.id)).filter((scan) => {
    const off = unmappedRoles(roles, scan.roles).length > 0;
    if (off) run.roleNotMapped.push(scan.id);
    return !off;
  });
  if (scans.length === 0) return run;
  const skipped = projectsNotTypeScript(roles);
  if (skipped.length > 0) run.notTypeScript = { projects: skipped, checks: scans.map((scan) => scan.id) };
  // With no TypeScript project, nothing is read and no scan runs.
  if (roles.projects.length > 0 && skipped.length === roles.projects.length) return run;

  run.ran = scans.map((scan) => scan.id);
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
  let code: Code;
  try {
    code = load(roles.base, repo.files, layoutOf(roles), settings);
  } catch (error) {
    run.findings = scans.map((scan) => failed(scan.id, `the code could not be read (${reason(error)})`));
    return run;
  }
  for (const scan of scans) {
    try {
      run.findings.push(...scan.run(code, repo, limits).map((found) => ({ check: scan.id, ...found })));
    } catch (error) {
      run.findings.push(failed(scan.id, reason(error)));
    }
  }
  return run;
}
