/**
 * The code scans: the checks that read the parsed code. They run when a turn
 * ends, at commit and at push, on the role-map projects `.zita/stack.json`
 * says are TypeScript (and, for the scans that read it, Python).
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
import { pythonProjects, reachOf } from "./python.ts";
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
  /** The role-map projects the scans skipped because the stack names no language they read for them, and the IDs that turns off there. */
  notTypeScript: { projects: string[]; checks: string[] };
  /** The Python projects (not TypeScript) skipped by the scans that do not read Python yet, and those IDs. */
  notReadInPython?: { projects: string[]; checks: string[] };
  findings: CheckFinding[];
}

/** Which projects the checks `ids` skip, and why, and which of them read any project at all. */
export interface Reading {
  notTypeScript: { projects: string[]; checks: string[] };
  notReadInPython?: { projects: string[]; checks: string[] };
  /** The IDs that read at least one project. */
  reads: string[];
}

/** Where the code scans or judged checks `ids` read the role-map projects. */
export function readingOf(roles: RoleMap, ids: readonly string[], settings: CodeSettings): Reading {
  const notTypeScript = projectsNotTypeScript(roles, settings);
  const python = pythonProjects(settings);
  const reaches = ids.map((id) => ({ id, reach: reachOf(id, roles.projects.length, notTypeScript, python) }));
  // A project that is neither is skipped by every check, as before Python was read.
  const neither = reaches[0]?.reach.notTypeScript ?? [];
  const notPorted = reaches.filter(({ reach }) => reach.notReadInPython.length > 0);
  const [firstNotPorted] = notPorted;
  return {
    notTypeScript: neither.length > 0 ? { projects: neither, checks: [...ids] } : { projects: [], checks: [] },
    ...(firstNotPorted === undefined ? {} : { notReadInPython: { projects: firstNotPorted.reach.notReadInPython, checks: notPorted.map(({ id }) => id) } }),
    reads: reaches.filter(({ reach }) => reach.off === null).map(({ id }) => id),
  };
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
  const where = readingOf(
    roles,
    scans.map((scan) => scan.id),
    settings,
  );
  run.notTypeScript = where.notTypeScript;
  if (where.notReadInPython !== undefined) run.notReadInPython = where.notReadInPython;
  // A scan that reads no project runs on nothing.
  const reading = scans.filter((scan) => where.reads.includes(scan.id));
  if (reading.length === 0) return run;

  run.ran = reading.map((scan) => scan.id);
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
  let code: Code;
  try {
    code = load(roles.base, repo.files, layoutOf(roles), settings);
  } catch (error) {
    run.findings = reading.map((scan) => failed(scan.id, `the code could not be read (${reason(error)})`));
    return run;
  }
  for (const scan of reading) {
    try {
      // Not blocking until the engine reads the repo's setting for the ID.
      run.findings.push(...scan.run(code, repo, limits).map((found) => ({ check: scan.id, blocking: false, ...found })));
    } catch (error) {
      run.findings.push(failed(scan.id, reason(error)));
    }
  }
  return run;
}
