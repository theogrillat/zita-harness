/**
 * The run on the base commit: what a check finds where the branch left the
 * default branch. The sorter asks it for what the base files cannot tell: a
 * finding the baseline does not hold (drift or new?), and a measure's value
 * there.
 *
 * The checks run as `zita baseline` runs them, over a copy of the base commit
 * read as if every file were new, with the `.zita/` of the working tree: the
 * definitions of today, on the code of then. The copy lives in zita's folder
 * for the checkout and is removed after the run; the working tree and the
 * repo's git folder are never touched.
 *
 * What a check found is kept in `base-run.json` in zita's folder for the
 * checkout, by base commit and by the check's fingerprint, so each check runs
 * there once per base commit and definition. A check that could not run is
 * not kept: the next gate tries again.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { entryKey } from "../baseline.ts";
import { baselinePhases, runBaselineChecks, type BaselinePlace } from "../baseline-run.ts";
import { PHASES, reportProgress, type Progress } from "../progress.ts";
import type { BaseRunEvent } from "./base-run-progress.ts";
import { installedIn, linkInstalled } from "../gates/scratch-tree.ts";
import { readRoleMap } from "../roles.ts";
import { readStack } from "../stack.ts";
import { identityOf, type CheckFinding } from "./findings.ts";
import type { AtBase, BaseFinding, BaseRunner } from "./ratchet.ts";

/** The file's name inside zita's folder for one checkout. */
export const BASE_RUN_FILE = "base-run.json";

/** 256 MiB: room for the list of a large tree's files. */
const MAX_OUTPUT_BYTES = 268_435_456;

/** How the folder of a copy of the base commit starts, in zita's folder for the checkout. */
const COPY_PREFIX = "base-tree-";
/** A copy this old was left by a gate that was killed: no run on the base commit lasts a day. */
const LEFT_BEHIND_MS = 24 * 60 * 60 * 1000;

const FindingSchema = z.strictObject({
  file: z.string(),
  subjectHash: z.string(),
  count: z.number().int().min(1),
  measure: z.strictObject({ name: z.string(), value: z.number() }).optional(),
});
const CacheSchema = z.strictObject({
  version: z.literal(1),
  /** The base commit every check below ran on. */
  commit: z.string(),
  checks: z.record(z.string(), z.strictObject({ fingerprint: z.string(), findings: z.array(FindingSchema) })),
});
type Cache = z.infer<typeof CacheSchema>;

/** What is kept for `commit`; nothing when the file is missing, unreadable, or for another commit. */
async function readCache(stateDir: string, commit: string): Promise<Cache> {
  const empty: Cache = { version: 1, commit, checks: {} };
  try {
    const parsed = CacheSchema.safeParse(JSON.parse(await readFile(join(stateDir, BASE_RUN_FILE), "utf8")));
    return parsed.success && parsed.data.commit === commit ? parsed.data : empty;
  } catch {
    return empty;
  }
}

/** Writes the file in one step, through a temporary file renamed over it. */
async function writeCache(stateDir: string, cache: Cache): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const temporary = join(stateDir, `${BASE_RUN_FILE}.${String(process.pid)}.${randomUUID()}`);
  await writeFile(temporary, JSON.stringify(cache));
  await rename(temporary, join(stateDir, BASE_RUN_FILE));
}

/** A check's findings as the sorter reads them: one per identity, counted, a measure with its name and value. */
export function baseFindings(findings: readonly CheckFinding[]): BaseFinding[] {
  const found = new Map<string, BaseFinding>();
  for (const finding of findings) {
    const { file, subjectHash } = identityOf(finding);
    const key = entryKey({ file, subjectHash });
    const known = found.get(key);
    if (known !== undefined) known.count += 1;
    else found.set(key, { file, subjectHash, count: 1, ...(finding.subject.kind === "measure" ? { measure: { name: finding.subject.name, value: finding.subject.value } } : {}) });
  }
  return [...found.values()];
}

/** Runs git in `cwd` with the process's environment and `extra`, and returns what it printed. */
function git(cwd: string, args: readonly string[], extra: NodeJS.ProcessEnv = {}): string {
  const run = spawnSync("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", env: { ...process.env, ...extra }, maxBuffer: MAX_OUTPUT_BYTES });
  if (run.status !== 0) throw new Error(`git ${args[0] ?? ""} failed: ${run.stderr.trim() || String(run.error ?? "no output")}`);
  return run.stdout;
}

/** No user or system git config: no filter of the machine runs on the copy's files as they are written. */
const NO_MACHINE_CONFIG = { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" };

/**
 * Runs `use` without the variables that tie a git command to one repository,
 * as git lists them (`GIT_DIR`, `GIT_INDEX_FILE` and the like), and puts them
 * back after. git sets them for a hook, where they name the checkout: with
 * them, every git command run on the copy would read, and write, the checkout
 * instead. Outside a hook none is set and nothing changes.
 */
async function untied<T>(gitRoot: string, use: () => Promise<T>): Promise<T> {
  const names = git(gitRoot, ["rev-parse", "--local-env-vars"]).split("\n").filter((name) => name !== "");
  const kept = names.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]] as const]));
  for (const [name] of kept) delete process.env[name];
  try {
    return await use();
  } finally {
    for (const [name, value] of kept) process.env[name] = value;
  }
}

/** Removes the copies a killed gate left in `stateDir`. A copy another gate is using now is young, and stays. */
async function removeLeftBehind(stateDir: string, now = Date.now()): Promise<void> {
  for (const name of await readdir(stateDir)) {
    if (!name.startsWith(COPY_PREFIX)) continue;
    const folder = join(stateDir, name);
    try {
      if (now - (await stat(folder)).mtimeMs > LEFT_BEHIND_MS) await rm(folder, { recursive: true, force: true });
    } catch {
      // Another gate removed it meanwhile: nothing is left to remove.
    }
  }
}

/**
 * Runs `use` on a copy of `commit`: a git repo of its own in zita's folder
 * for the checkout, holding that commit's files, the `.zita/` of the working
 * tree in place of the commit's, and links to the folders that `.zita/` says
 * packages are installed in (`projects.<p>.installed`), as the push gates'
 * copy has them. It reads the objects of the repo at `gitRoot` and writes nothing
 * there. The copy is removed after, whatever `use` did.
 */
export async function withBaseTree<T>({ gitRoot, zitaDir, stateDir }: BaselinePlace, commit: string, use: (copy: BaselinePlace) => Promise<T>): Promise<T> {
  await mkdir(stateDir, { recursive: true });
  await removeLeftBehind(stateDir);
  const root = realpathSync(await mkdtemp(join(stateDir, COPY_PREFIX)));
  try {
    // Read from the checkout first, as the process sees it.
    const format = git(gitRoot, ["rev-parse", "--show-object-format"]).trim();
    const objects = resolve(gitRoot, git(gitRoot, ["rev-parse", "--git-path", "objects"]).trim());
    return await untied(gitRoot, async () => {
      git(root, ["init", "-q", `--object-format=${format}`], NO_MACHINE_CONFIG);
      // The copy borrows the repo's objects: nothing is fetched or copied.
      await writeFile(join(root, ".git", "objects", "info", "alternates"), `${objects}\n`);
      git(root, ["read-tree", commit], NO_MACHINE_CONFIG);
      git(root, ["checkout-index", "-a", "-u", "-q"], NO_MACHINE_CONFIG);
      const inside = relative(realpathSync(gitRoot), realpathSync(dirname(zitaDir)));
      const copyZita = join(root, inside, ".zita");
      await rm(copyZita, { recursive: true, force: true });
      await mkdir(dirname(copyZita), { recursive: true });
      await cp(zitaDir, copyZita, { recursive: true });
      const roles = await readRoleMap(zitaDir);
      await linkInstalled(gitRoot, root, installedIn(gitRoot, dirname(zitaDir), await readStack(zitaDir, roles), roles));
      return await use({ gitRoot: root, zitaDir: copyZita, stateDir });
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Where the run on the base commit reads: the checkout, its base commit, and each check's fingerprint today. */
export interface BaseRunSetup extends BaselinePlace {
  /** The base commit, read when a check is first asked for. */
  commit(): string;
  fingerprint(check: string): string;
  /** Told what the run on the base commit does, while it runs. Not told anything when every check is answered from the file. */
  tell?: ((event: BaseRunEvent) => void) | undefined;
}

/**
 * The run on the base commit for one checkout. A check kept for this commit
 * and fingerprint is answered from the file; the others run together on one
 * copy of the commit. A copy that cannot be made, or a check that does not
 * run there, is a failure with its reason, never a clean answer.
 */
export function baseRunner(setup: BaseRunSetup): BaseRunner {
  return async (checks) => {
    const answers = new Map<string, AtBase>();
    const fail = (missing: readonly string[], reason: string) => {
      for (const check of missing) answers.set(check, { kind: "failed", reason });
      return answers;
    };
    let commit: string;
    try {
      commit = setup.commit();
    } catch (error) {
      return fail(checks, `the base commit could not be read (${error instanceof Error ? error.message : String(error)})`);
    }
    const cache = await readCache(setup.stateDir, commit);
    const missing: string[] = [];
    for (const check of checks) {
      const kept = cache.checks[check];
      if (kept !== undefined && kept.fingerprint === setup.fingerprint(check)) answers.set(check, { kind: "ran", findings: kept.findings });
      else missing.push(check);
    }
    if (missing.length === 0) return answers;
    const tell = setup.tell ?? (() => undefined);
    // Nothing kept for a check on this commit: a first run. Else what was kept was found with other definitions.
    const why = missing.some((check) => cache.checks[check] === undefined) ? "first" : "changed";
    const steps = reportProgress((event) => tell({ kind: "step", event }));
    const progress: Progress = {
      step: steps.step.bind(steps),
      phase: (phase) => tell({ kind: "phase", phase }),
      // The copy reads its own installed programs: what runs there is what it says, not what the working tree foretold.
      plan: (phases) => tell({ kind: "planned", phases: [PHASES.copy, ...phases] }),
    };
    let run: Awaited<ReturnType<typeof runBaselineChecks>>;
    try {
      tell({ kind: "begun", commit, why, phases: [PHASES.copy, ...(await baselinePhases(setup.zitaDir, new Set(missing)))] });
      tell({ kind: "phase", phase: PHASES.copy });
      run = await withBaseTree(setup, commit, (copy) => runBaselineChecks(copy, new Set(missing), progress));
    } catch (error) {
      return fail(missing, `the copy of the base commit could not be checked (${error instanceof Error ? error.message : String(error)})`);
    } finally {
      steps.stop();
      tell({ kind: "ended" });
    }
    const ran: Cache["checks"] = {};
    for (const check of missing) {
      const found = run.recorded.get(check);
      if (found === undefined) {
        answers.set(check, { kind: "failed", reason: run.notRecorded.find((off) => off.check === check)?.reason ?? "it did not run there" });
        continue;
      }
      const findings = baseFindings(found);
      ran[check] = { fingerprint: setup.fingerprint(check), findings };
      answers.set(check, { kind: "ran", findings });
    }
    // Read again: another gate of this checkout may have written since.
    if (Object.keys(ran).length > 0) {
      const latest = await readCache(setup.stateDir, commit);
      await writeCache(setup.stateDir, { ...latest, checks: { ...latest.checks, ...ran } });
    }
    return answers;
  };
}
