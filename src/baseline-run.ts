/**
 * The checks a baseline records, run over the whole repo as if every file
 * were new: the working tree against the empty tree, whatever the zones.
 *
 * Left out, as ADR decision 19 and TECH-174 say: the reviewers and the judged
 * checks (they judge only what a change touched), the push gates (they test
 * the change), the checks that only look at the change itself (they have no
 * old code), and the secrets scan (it reads only the change: what is staged,
 * or the changed files). A
 * rule or lint rule mapped to one of those IDs still reads whole files, so its
 * findings are recorded.
 */
import { codeCheckIds, codeCheckPhases, loadCodeChecks, runCodeChecks, typesNotRun, type CodeChecks } from "./turn-end/code-checks.ts";
import { TYPE_CHECK } from "./type-check.ts";
import { withoutUnread, withoutUnreadFindings } from "./turn-end/check-change.ts";
import type { CheckFinding } from "./turn-end/findings.ts";
import { emptyTree, gitRepo } from "./turn-end/git-repo.ts";
import { CHECK_FAILED, failedFinding, GIT_CHECKS, runChecks } from "./turn-end/run.ts";
import { TOOL_CHECKS } from "./turn-end/checks/tool-checks.ts";
import { withToolbox } from "./turn-end/toolbox.ts";
import { reachOff } from "./code-scans/python.ts";
import { CODE_SCANS, runCodeScans } from "./code-scans/run.ts";
import { languagesOf, reachIn, withStack } from "./code-scans/stack.ts";
import { codeSettings, readConfig } from "./config.ts";
import { loadLint } from "./lint.ts";
import { readManifest } from "./manifest.ts";
import { readRoleMap } from "./roles.ts";
import { loadRules } from "./rules.ts";
import { readStack } from "./stack.ts";
import { readThresholds } from "./thresholds.ts";
import { fingerprintOf, readBaseline, staleChecks, type Definitions } from "./baseline.ts";
import { PHASES, SILENT, type Phase, type Progress } from "./progress.ts";

/**
 * zita's checks that only look at the change, or only at what is staged or changed:
 * run on a whole repo they find nothing that was already there.
 */
export const CHANGE_ONLY: ReadonlySet<string> = new Set(["CTX-1", "FEA-2", "FEA-3", "FEA-9", "FEA-10", "PRD-18", "TST-6", "TST-19", "PRD-13"]);

/** zita's single-run checks a baseline records: the git checks and the tool checks, but the change-only ones. */
const RECORDED_CHECKS = [...GIT_CHECKS, ...TOOL_CHECKS].filter((check) => !CHANGE_ONLY.has(check.id));

/** The IDs of zita's own checks a baseline records: those single-run checks and the code scans. A rule, lint rule or the type check is recorded under any ID. */
export const RECORDED_IDS: ReadonlySet<string> = new Set([...RECORDED_CHECKS, ...CODE_SCANS].map((check) => check.id));

/**
 * The IDs of `applied` a baseline records in this repo: zita's recorded
 * checks, and every ID a rule, a lint rule or the type check reports under.
 */
export function recordableIds(applied: ReadonlySet<string>, code: CodeChecks): string[] {
  const own = new Set(codeCheckIds(code));
  return [...applied].filter((id) => RECORDED_IDS.has(id) || own.has(id));
}

/** Why an applied check ID gives the baseline nothing. */
export type NotRecorded = { check: string; reason: string };

/** What one baseline run found. */
export interface BaselineRun {
  /** The commit the run read, and what the repo's checks depend on. */
  definitions: Definitions;
  /** The applied IDs that ran without failing, with their findings (none for a clean check). */
  recorded: ReadonlyMap<string, readonly CheckFinding[]>;
  /** The applied IDs the run could not record: a check that failed or cannot run here, a role not mapped, or a kind a baseline leaves out. */
  notRecorded: readonly NotRecorded[];
}

/** What the checks' findings depend on in the repo's `.zita/`, as the checks read it: what a fingerprint is made of. */
export async function readDefinitions(zitaDir: string): Promise<Definitions> {
  const [roles, config, thresholds, rules, lint] = await Promise.all([
    readRoleMap(zitaDir),
    readConfig(zitaDir),
    readThresholds(zitaDir),
    loadRules(zitaDir),
    loadLint(zitaDir),
  ]);
  return { roles, rules: rules.rules, lint: lint.rules, thresholds: thresholds.values, settings: codeSettings(config.ok ? config.config : null) };
}

/** Where a baseline run reads and writes: the git root, the `.zita/` folder, and zita's folder for the checkout. */
export interface BaselinePlace {
  gitRoot: string;
  zitaDir: string;
  stateDir: string;
}

/** What a run over the whole repo reads in `.zita/` first: the definitions, the applied IDs among `ids`, and the rules, lint and type check they apply. */
async function readRun(zitaDir: string, ids: ReadonlySet<string>): Promise<{ definitions: Definitions; applied: Set<string>; code: CodeChecks }> {
  const [manifest, definitions] = await Promise.all([readManifest(zitaDir), readDefinitions(zitaDir)]);
  const applied = new Set([...manifest.applied].filter((id) => ids.has(id)));
  return { definitions, applied, code: await loadCodeChecks(zitaDir, definitions.roles, applied, definitions.thresholds) };
}

/**
 * The applied checks a baseline records that `.zita/baseline.json` holds
 * under another definition than today's, in order: their findings never block
 * until a person records them again. None when the file counts as no baseline.
 */
export async function readStaleChecks(zitaDir: string): Promise<string[]> {
  const baseline = await readBaseline(zitaDir);
  if (baseline.kind !== "valid") return [];
  const { definitions, applied, code } = await readRun(zitaDir, (await readManifest(zitaDir)).applied);
  return staleChecks(baseline, (check) => fingerprintOf(check, definitions), recordableIds(applied, code));
}

/** The phases a run of `applied` goes through, in order. */
function phasesOf(applied: ReadonlySet<string>, code: CodeChecks): Phase[] {
  if (applied.size === 0) return [];
  return [
    ...(RECORDED_CHECKS.some((check) => applied.has(check.id)) ? [PHASES.checks] : []),
    ...(CODE_SCANS.some((scan) => applied.has(scan.id)) ? [PHASES.scans] : []),
    ...codeCheckPhases(code),
  ];
}

/**
 * The phases `runBaselineChecks` will go through for `ids`, read from
 * `zitaDir` before it runs, so that a run can say how many steps it has.
 */
export async function baselinePhases(zitaDir: string, ids: ReadonlySet<string>): Promise<Phase[]> {
  const { applied, code } = await readRun(zitaDir, ids);
  return phasesOf(applied, code);
}

/**
 * Runs, over the whole repo, every check whose ID is `applied` and in `ids`,
 * and that a baseline records. Every finding is kept: no cap per file. With
 * `testFiles`, the tests run only for those files, by each project's related
 * command: the run on the base commit asks only about them.
 * `progress` is told of each step: each check, each of the repo's commands,
 * the code scans, the rules and lint, and each type check; and of each
 * phase as it begins, after the list of them all.
 */
export async function runBaselineChecks(
  { gitRoot, zitaDir, stateDir }: BaselinePlace,
  ids: ReadonlySet<string>,
  progress: Progress = SILENT,
  testFiles?: readonly string[],
): Promise<BaselineRun> {
  const { definitions, applied, code } = await readRun(zitaDir, ids);
  const { roles, settings, thresholds } = definitions;
  const phases = phasesOf(applied, code);
  progress.plan?.(phases);
  const recordable = new Set(recordableIds(applied, code));
  const notRecorded: NotRecorded[] = [...applied]
    .filter((id) => !recordable.has(id))
    .map((check) => ({ check, reason: "a baseline leaves it out: reviewers, judged checks, push gates and checks of the change alone have no old code to record" }));
  const recorded = new Map<string, CheckFinding[]>();
  if (applied.size === 0) return { definitions, recorded, notRecorded };

  const repo = withoutUnread(gitRepo(gitRoot, roles.base, emptyTree(gitRoot)), roles);
  // As at push: there, every project that runs its tests runs them, the full suite where it names no related tests.
  const stack = await readStack(zitaDir, roles);
  // The stack says which projects the checks that parse the code read, and in which language.
  const read = withStack(settings, stack, roles);
  const where = { base: roles.base, gitRoot, roles, applied, stack, stage: "push" as const, stateDir, settings: read, thresholds, progress, testFiles };
  if (phases.includes(PHASES.checks)) progress.phase?.(PHASES.checks);
  const tools = await withToolbox(where, (toolbox) => runChecks(repo, toolbox, RECORDED_CHECKS));
  const runScans = () => runCodeScans(repo, roles, applied, read, failedFinding, undefined, thresholds);
  if (phases.includes(PHASES.scans)) progress.phase?.(PHASES.scans);
  const scans = phases.includes(PHASES.scans)
    ? await progress.step("the code scans", async () => runScans(), (ran) => ran.findings.length)
    : runScans();
  const own = await runCodeChecks(repo, roles, code, undefined, Number.POSITIVE_INFINITY, progress);
  const findings = withoutUnreadFindings({ ...tools, findings: [...tools.findings, ...scans.findings, ...own.findings] }, roles).findings;
  // A type check the stack gives no project to read, or whose command has no program here, did not run: it is not recorded as clean.
  const typesReason = typesNotRun(code.types);
  const typesOff = typesReason === null ? [] : [{ check: TYPE_CHECK.id, reason: `it did not run here: ${typesReason}` }];
  notRecorded.push(
    ...tools.unavailable,
    ...typesOff,
    ...[...tools.roleNotMapped, ...scans.roleNotMapped].map((check) => ({ check, reason: "role not mapped" })),
  );
  const failed = findings.filter((finding) => finding.message.startsWith(CHECK_FAILED));
  const failing = new Set(failed.map((finding) => finding.check));
  // One line per check, though its rules and its lint rules may both have failed.
  for (const check of failing) notRecorded.push({ check, reason: failed.filter((finding) => finding.check === check).map((finding) => finding.message).join("; ") });
  // The rules, lint and type check read every file: one that matched no file is clean, not off.
  for (const id of [...tools.ran, ...scans.ran, ...codeCheckIds(code)]) if (!failing.has(id) && !typesOff.some((off) => off.check === id)) recorded.set(id, []);
  for (const finding of findings) recorded.get(finding.check)?.push(finding);
  // A code scan with no project to read gives nothing, and says which stack setting is missing.
  const languages = languagesOf(stack, roles);
  for (const id of applied)
    if (recordable.has(id) && !recorded.has(id) && !notRecorded.some((off) => off.check === id))
      notRecorded.push({ check: id, reason: `it did not run here: ${reachOff(reachIn(id, languages), stack) ?? "no project in roles.json"}` });
  return { definitions, recorded, notRecorded };
}
