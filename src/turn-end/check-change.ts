import { createHash } from "node:crypto";
import { baseRunner, startedEarly } from "./base-run.ts";
import type { BaseRunEvent } from "./base-run-progress.ts";
import { changeSize } from "./checks/ctx-1-change-size.ts";
import { READS_TESTS } from "./checks/tests.ts";
import { codeCheckIds, loadCodeChecks, runCodeChecks } from "./code-checks.ts";
import { withDisputes } from "./disputes.ts";
import type { CheckFinding } from "./findings.ts";
import { baseCommit, gitRepo } from "./git-repo.ts";
import { sortByBaseline, withoutBaseline, type BaseRunner } from "./ratchet.ts";
import { fingerprintOf } from "./repeat.ts";
import type { Repo } from "./repo.ts";
import { withToolbox } from "./toolbox.ts";
import { checksKey } from "../run-key.ts";
import { CHECK_FAILED, checksOf, failedFinding, runChecks, type CheckRun, type Stage } from "./run.ts";
import { fingerprintOf as definitionOf, readBaseline, type Baseline } from "../baseline.ts";
import { readDefinitions } from "../baseline-run.ts";
import { blocks, type BlockingOverrides } from "../blocking.ts";
import { loadCode as loadFromDisk, type Code } from "../code-scans/code.ts";
import { CODE_SCANS, runCodeScans, type CodeLoader } from "../code-scans/run.ts";
import type { Court } from "../judged/judge.ts";
import { withStack } from "../code-scans/stack.ts";
import { JUDGED_CHECKS, runJudgedChecks } from "../judged/run.ts";
import { codeSettings, readConfig, type CodeSettings } from "../config.ts";
import { readStack } from "../stack.ts";
import { readManifest } from "../manifest.ts";
import { isUnread, readRoleMap, type RoleMap } from "../roles.ts";
import { MAX_RULE_FINDINGS } from "../rules.ts";
import { readThresholds } from "../thresholds.ts";
import type { TypeCheck } from "../type-check.ts";
import { effectiveZones, runnable, type ZoneSession } from "../zones.ts";
import { SILENT, type Progress } from "../progress.ts";
import type { SlotTurn } from "../run-slots.ts";

const noop = (): void => undefined;

/** What the checks of one stage found on the change. */
export interface CheckedChange {
  run: CheckRun;
  size: { files: number; lines: number };
  /** The change as one value; `unread` when git could not read it. */
  fingerprint: string;
  /** What this run found, for the next run of the same stage to take over when nothing changed: see `StageContext.earlier`. */
  found?: FoundBefore;
}

/** What a run found on one change with one set of checks, before the disputes were read. */
export interface FoundBefore {
  /** The whole change, the checks that ran, the repo's `.zita/` and zita's version, as one value. */
  key: string;
  run: CheckRun;
}

/** Whether a later run may take over what `run` found: not when a check failed, nor while a judge has questions left for a later run. Such a run is run again whole. */
export function reusable(run: CheckRun): boolean {
  return run.findings.every((finding) => !finding.message.startsWith(CHECK_FAILED)) && (run.unjudged ?? []).length === 0;
}

/** Reads the change. When git cannot, every applied check is a blocking finding that says it did not run. */
function readChange(gitRoot: string, base: string, ids: readonly string[]): Repo | CheckRun {
  try {
    return gitRepo(gitRoot, base);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ran: [...ids],
      roleNotMapped: [],
      unavailable: [],
      findings: ids.map((check) => failedFinding(check, `the change could not be read (${reason})`)),
    };
  }
}

/**
 * Whether each finding blocks: the one place it is decided for the gates. A
 * finding blocks when the repo marks its ID blocking (zita's default for its
 * source otherwise), unless it is minor. A finding that says its check did not
 * run stays blocking: a crash is never waved through.
 */
function withOverrides(run: CheckRun, overrides: BlockingOverrides): CheckRun {
  return {
    ...run,
    findings: run.findings.map(({ minor, ...finding }) =>
      finding.message.startsWith(CHECK_FAILED)
        ? finding
        : { ...finding, blocking: minor !== true && blocks(finding.source ?? "check", [finding.check], overrides) },
    ),
  };
}

/**
 * The change without the files no check reads: no check sees them changed,
 * counts their lines or reads their diff. The tree itself stays whole, so a
 * tool still resolves an import to a generated file.
 */
export function withoutUnread(repo: Repo, roles: RoleMap): Repo {
  if (roles.unread.length === 0) return repo;
  // A change read against the empty tree has a line for every line of the repo: ask once per path.
  const unreadByPath = new Map<string, boolean>();
  const read = ({ path }: { path: string }) => {
    let answer = unreadByPath.get(path);
    if (answer === undefined) {
      answer = isUnread(roles, path);
      unreadByPath.set(path, answer);
    }
    return !answer;
  };
  return {
    files: repo.files,
    filesAtBase: repo.filesAtBase,
    changedFiles: repo.changedFiles.filter(read),
    addedLines: repo.addedLines.filter(read),
    removedLines: repo.removedLines.filter(read),
    read: (path) => repo.read(path),
    readAtBase: (path) => repo.readAtBase(path),
  };
}

/**
 * The checks that still read the paths no check reads. A secret leaks from a
 * generated or vendored file as much as from any other: the secrets scan is a
 * production risk, not a judgement of code someone wrote, so it keeps those
 * files in its change and its findings on them.
 */
const READS_UNREAD: ReadonlySet<string> = new Set(["PRD-13"]);

/** The run without the findings on a file no check reads, but those of a check that still reads them. */
export function withoutUnreadFindings(run: CheckRun, roles: RoleMap): CheckRun {
  if (roles.unread.length === 0) return run;
  return {
    ...run,
    findings: run.findings.filter((finding) => finding.file === undefined || READS_UNREAD.has(finding.check) || !isUnread(roles, finding.file)),
  };
}

/** The repo's library names for the code scans; none when `zita.json` cannot be read. */
async function readCodeSettings(zitaDir: string): Promise<CodeSettings> {
  const config = await readConfig(zitaDir);
  return codeSettings(config.ok ? config.config : null);
}

/** Where a stage runs, and what it can reuse there. */
export interface StageContext {
  /** zita's folder for the checkout: the tools write their reports under it, and the disputes are read from it. */
  stateDir: string;
  /** The session's loaded type check, at turn end in pi; a gate outside pi loads its own. */
  types?: TypeCheck | undefined;
  /** Where the code scans get the parsed code. */
  loadCode?: CodeLoader | undefined;
  /** The judge and its verdicts. The judged checks run at turn end only, and only with one. */
  court?: Court | undefined;
  /**
   * The live sessions' zone overrides over the repo default: the session's
   * own at turn end, every live session's at a hook. None: the repo default.
   */
  zoneSessions?: readonly ZoneSession[] | undefined;
  /** What the checks find on the base commit, for the baseline to tell drift from new. A gate runs them on a copy of that commit. */
  atBase?: BaseRunner | undefined;
  /** Told what a run on a copy of the base commit does, while it runs: shown to the developer. */
  tellBaseRun?: ((event: BaseRunEvent) => void) | undefined;
  /** Where what the checks found on base commits is kept, for every checkout of the repo (`baseRunsHome`). `stateDir` when not set. */
  baseRunsDir?: (() => string | undefined) | undefined;
  /**
   * What the last run of this stage found. When the change and the checks are
   * the same, no check runs again: its findings are taken over, and only the
   * disputes, which the agent may have made since, are read anew.
   */
  earlier?: FoundBefore | undefined;
  /** Told of each step while the checks run, with how long it took: `zita check <stage> --timings`. Silent by default. */
  progress?: Progress | undefined;
  /**
   * The host's run slot (`run-slots.ts`): taken once the change is known to
   * need a run, before any code is loaded or tool started, and given back once
   * the change's own checks are done, before the run on the base commit, which
   * takes a slot of its own. None: the run takes no slot.
   */
  slot?: SlotTurn | undefined;
}

/**
 * At most ten findings per rule and file, and per file for the type check,
 * in the order they came: those on lines the change added first. With a
 * baseline the rules, lint and type check give every finding, so that an old
 * one never hides a new one; this is the same limit, on what the baseline
 * leaves.
 */
function capped(findings: readonly CheckFinding[]): CheckFinding[] {
  const seen = new Map<string, number>();
  return findings.filter((finding) => {
    if (finding.source === undefined || finding.file === undefined) return true;
    const key = JSON.stringify([finding.source, finding.check, finding.by ?? "", finding.file]);
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count <= MAX_RULE_FINDINGS;
  });
}

/**
 * A loader that parses the code once per run: the code scans and the judged
 * checks share it. It reuses what it parsed only for the very same arguments;
 * any other call parses again.
 */
function once(load: CodeLoader): CodeLoader {
  let last: { args: Parameters<CodeLoader>; result: { code: Code } | { error: unknown } } | null = null;
  return (...args) => {
    if (last === null || args.some((arg, index) => arg !== last!.args[index])) {
      let result: { code: Code } | { error: unknown };
      try {
        result = { code: load(...args) };
      } catch (error) {
        result = { error };
      }
      last = { args, result };
    }
    if ("error" in last.result) throw last.result.error;
    return last.result.code;
  };
}

type Skipped = "notTypeScript" | "notReadInPython";

/** The projects the code scans and the judged checks skip for one reason (the same ones), with every check that turns off there. */
function combinedSkipped(key: Skipped, first: CheckRun, second: CheckRun): Partial<Pick<CheckRun, Skipped>> {
  const skipped = [first[key], second[key]].flatMap((part) => (part !== undefined && part.projects.length > 0 ? [part] : []));
  const [any] = skipped;
  if (any === undefined) return {};
  return { [key]: { projects: any.projects, checks: [...new Set(skipped.flatMap((part) => part.checks))] } };
}

/** One run from the runs of the git and tool checks, the code scans, and the rules, lint and type check. */
function merge(first: CheckRun, ...others: CheckRun[]): CheckRun {
  return others.reduce(
    (merged, other) => ({
      ...merged,
      ran: [...new Set([...merged.ran, ...other.ran])],
      roleNotMapped: [...merged.roleNotMapped, ...other.roleNotMapped],
      unavailable: [...merged.unavailable, ...other.unavailable],
      ...(merged.partly === undefined && other.partly === undefined ? {} : { partly: [...(merged.partly ?? []), ...(other.partly ?? [])] }),
      findings: [...merged.findings, ...other.findings],
      ...combinedSkipped("notTypeScript", merged, other),
      ...combinedSkipped("notReadInPython", merged, other),
      ...(merged.unjudged === undefined && other.unjudged === undefined ? {} : { unjudged: [...(merged.unjudged ?? []), ...(other.unjudged ?? [])] }),
    }),
    first,
  );
}

/**
 * The one engine behind the turn end and the git hooks: reads the repo's
 * statuses and role map, reads the change, and runs the stage's checks whose
 * ID is `applied` (the git checks and the tool checks) and, once those have
 * started their processes, beside them the code scans, then the rules, lint
 * and type check again on what the change touched, with
 * the repo's thresholds and blocking overrides. The baseline then sorts the
 * findings: the old ones leave the run, drift and the findings of a stale or
 * unrecorded check are kept apart to be shown, and only the new ones stay to
 * be flagged (`ratchet.ts`). Each finding left carries the agent's dispute of
 * it, when it made one, and blocks as that dispute's state says at this stage. Null when no such check exists or the change is
 * empty: nothing ran. A change to paths no check reads is empty to every
 * check but those that still read them (`READS_UNREAD`), which get the whole
 * change.
 */
export async function checkChange(gitRoot: string, zitaDir: string, stage: Stage, context: StageContext): Promise<CheckedChange | null> {
  const { stateDir, types } = context;
  const progress = context.progress ?? SILENT;
  const loadCode = once(context.loadCode ?? loadFromDisk);
  // The judged checks run at turn end only, and only with a judge.
  const court = stage === "turn-end" ? context.court : undefined;
  const judged = court === undefined ? [] : JUDGED_CHECKS;
  const [manifest, roles, names, thresholds, baseline] = await Promise.all([
    readManifest(zitaDir),
    readRoleMap(zitaDir),
    readCodeSettings(zitaDir),
    readThresholds(zitaDir),
    readBaseline(zitaDir),
  ]);
  // The stack says which projects are Python, and how their tests are written.
  const settings = withStack(names, await readStack(zitaDir, roles), roles);
  const checks = checksOf(stage);
  // Only the applied IDs whose zone is on run, whatever kind of check they are.
  const applied = runnable(manifest.applied, effectiveZones(manifest.zonesOff, context.zoneSessions ?? []));
  // Listed from `.zita/` alone, before the run may start a tool: ruff is asked about its rules once the run has its slot.
  const listed = await loadCodeChecks(zitaDir, roles, applied, thresholds.values, { askRuff: false });
  // Every ID that would run here: the stage's checks, the code scans, and the rules, lint and type check.
  const ids = [
    ...new Set([...[...checks, ...CODE_SCANS, ...judged].map((check) => check.id).filter((id) => applied.has(id)), ...codeCheckIds(listed)]),
  ];
  if (ids.length === 0) return null;

  const whole = await progress.step("reading the change", async () => readChange(gitRoot, roles.base, ids));
  if (!("read" in whole)) return { run: whole, size: { files: 0, lines: 0 }, fingerprint: "unread" };
  if (whole.changedFiles.length === 0) return null;
  const change = withoutUnread(whole, roles);
  // Not the base commit: a rebase that left the branch's files as they were reuses the run.
  const key = createHash("sha256").update(JSON.stringify([stage, fingerprintOf(whole), ids.toSorted(), await checksKey(zitaDir)])).digest("hex");
  if (context.earlier?.key === key) {
    // A verdict a judge gave in the earlier run was put to the agent then.
    const known = { ...context.earlier.run, findings: context.earlier.run.findings.map((finding) => (finding.judged === "new" ? { ...finding, judged: "known" as const } : finding)) };
    return {
      run: await withDisputes(stateDir, known, stage),
      size: changeSize(change, await readStack(zitaDir, roles)),
      fingerprint: fingerprintOf(change),
      found: { key, run: known },
    };
  }
  const onlyUnread = change.changedFiles.length === 0;
  const readsUnread = checks.filter((check) => READS_UNREAD.has(check.id));
  if (onlyUnread && !readsUnread.some((check) => applied.has(check.id))) return null;
  await context.slot?.take();
  const code = await loadCodeChecks(zitaDir, roles, applied, thresholds.values);
  const limits = thresholds.values;
  const stack = await readStack(zitaDir, roles);
  const where = { base: roles.base, gitRoot, roles, applied, stack, stage, stateDir, settings, thresholds: limits, progress };
  // A change to unread files alone runs only the checks that still read them.
  const others = onlyUnread ? [] : checks.filter((check) => !READS_UNREAD.has(check.id));
  const definitions = baseline.kind === "valid" ? await readDefinitions(zitaDir) : null;
  const fingerprint = (check: string) => (definitions === null ? "" : definitionOf(check, definitions));
  const runAtBase = () => baseRunner({ gitRoot, zitaDir, stateDir, commit: () => baseCommit(gitRoot), fingerprint, tell: context.tellBaseRun, keptIn: context.baseRunsDir });
  // At push the run on the base commit starts now, in its own process, beside the checks: on every
  // check the baseline holds as defined today, which the sorter may ask of it. What it runs is kept
  // for the next push on this base commit.
  // A change to unread files alone runs no check a baseline records. The checks that read the
  // tests run there only the tests the sorter asks about, which the change's run tells: they wait for it.
  const heldToday =
    baseline.kind === "valid" && !onlyUnread ? ids.filter((id) => !READS_TESTS.has(id) && baseline.baseline.checks[id]?.fingerprint === fingerprint(id)) : [];
  const early = stage === "push" && heldToday.length > 0 ? startedEarly(context.atBase ?? runAtBase(), heldToday) : null;
  const { promise: started, resolve: processesStarted } = Promise.withResolvers<void>();
  const toolsRun = progress.step("the git, tool and gate checks", () =>
    withToolbox(where, async (toolbox) => merge(await runChecks(change, toolbox, others, processesStarted), await runChecks(whole, toolbox, readsUnread))),
  );
  // The code scans, the judged checks and the code checks read no unread file:
  // a change to unread files alone gives them nothing to read.
  let run: CheckRun;
  if (onlyUnread) run = await toolsRun;
  else {
    // The code scans, the rules, lint and the type check keep this thread busy
    // for seconds and need nothing the tools find: the tools start their
    // processes first, then all of them run while those processes do.
    await Promise.race([toolsRun.then(noop, noop), started]);
    const scans = await progress.step("the code scans", async () => runCodeScans(change, roles, applied, settings, failedFinding, loadCode, limits));
    // With a baseline every finding is read, and the limit per file applies to what the baseline leaves.
    const codeRun = runCodeChecks(change, roles, code, types, baseline.kind === "valid" ? Number.POSITIVE_INFINITY : MAX_RULE_FINDINGS, progress);
    // Awaited below, after the tools: a failure is not left unhandled meanwhile.
    codeRun.catch(noop);
    const tools = await toolsRun;
    const judging =
      court === undefined ? [] : [await progress.step("the judged checks", () => runJudgedChecks(change, roles, applied, settings, court, failedFinding, loadCode, limits))];
    run = merge(
      tools,
      { ran: scans.ran, roleNotMapped: scans.roleNotMapped, unavailable: [], findings: scans.findings, notTypeScript: scans.notTypeScript, ...(scans.notReadInPython === undefined ? {} : { notReadInPython: scans.notReadInPython }) },
      ...judging,
      await codeRun,
    );
  }
  const found = withOverrides(withoutUnreadFindings(run, roles), manifest.overrides);
  // The slot is not held while this run waits for the run on the base commit: that run needs one.
  await context.slot?.release();
  const sort = async (held: Baseline): Promise<CheckRun> => {
    const atBase = early?.runner ?? context.atBase ?? runAtBase();
    const sorted = await sortByBaseline(found, { baseline: held, fingerprint, repo: change, atBase });
    // A run on the base commit the sorter did not ask of still ends here, not after the push.
    await early?.finish();
    return { ...sorted, findings: capped(sorted.findings) };
  };
  const undisputed =
    baseline.kind === "valid" ? await progress.step("sorting by the baseline, with the run on the base commit", () => sort(baseline.baseline)) : withoutBaseline(found, baseline);
  return {
    run: await withDisputes(stateDir, undisputed, stage),
    size: changeSize(change, stack),
    fingerprint: fingerprintOf(change),
    found: { key, run: undisputed },
  };
}
