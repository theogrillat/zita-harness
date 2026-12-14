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
 * What a check found is kept in `base-run.<commit>.json`, in a folder every
 * checkout of the repo shares (`baseRunsHome`), by the check's fingerprint,
 * so each check runs there once per base commit and definition, whichever
 * worktree asks. The ten most recently used base commits are kept. A check
 * that could not run is not kept: the next gate tries again.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { devNull } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { askChild } from "../child-process.ts";
import { repoKey, zitaHome } from "../home.ts";
import { entryKey } from "../baseline.ts";
import { baselinePhases, runBaselineChecks, type BaselinePlace } from "../baseline-run.ts";
import { PHASES, reportProgress, type Progress } from "../progress.ts";
import type { BaseRunEvent } from "./base-run-progress.ts";
import { lockBaseRun } from "./base-run-lock.ts";
import { takeRunSlot, type RunSlot } from "../run-slots.ts";
import { installedIn, linkInstalled } from "../gates/scratch-tree.ts";
import { readRoleMap } from "../roles.ts";
import { isLockfile, readStack, STACK_FILE } from "../stack.ts";
import { identityOf, type CheckFinding } from "./findings.ts";
import type { AskedFiles, AtBase, BaseFinding, BaseRunner } from "./ratchet.ts";
import { READS_TESTS } from "./checks/tests.ts";

/** The file that keeps what the checks found on `commit`, in the folder the runs are kept in. */
export const baseRunFile = (commit: string) => `base-run.${commit}.json`;
const KEPT_FILE = /^base-run\.[0-9a-f]+\.json$/;

/** How many base commits' runs are kept: the most recently used. */
const KEPT_COMMITS = 10;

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

/**
 * What the copy of the base commit reads from the checkout that asks, besides
 * the definitions a check's fingerprint covers: `.zita/stack.json` and the
 * lockfiles it lists, which say what the linked installed folders hold. A
 * run kept by another checkout answers only one with the same.
 */
async function copyKey(zitaDir: string): Promise<string> {
  const hash = createHash("sha256");
  const base = dirname(zitaDir);
  hash.update(await readFile(join(zitaDir, STACK_FILE), "utf8").catch(() => ""));
  const stack = await readStack(zitaDir, await readRoleMap(zitaDir));
  const lockfiles = git(base, ["ls-files", "-z"]).split("\0").filter((path) => path !== "" && isLockfile(stack, path));
  for (const path of lockfiles.toSorted()) hash.update(`\0${path}\0`).update(await readFile(join(base, path)).catch(() => ""));
  return hash.digest("hex").slice(0, 16);
}

/** `baseRunsHome`, or nothing when git cannot say where the repo's git folder is: the checkout's own folder then keeps the runs. */
export function sharedBaseRuns(gitRoot: string, zitaDir: string): string | undefined {
  try {
    return baseRunsHome(gitRoot, zitaDir);
  } catch {
    return undefined;
  }
}

/** What is kept for `commit` in `dir`; nothing when the file is missing or unreadable. A file read is marked used now. */
async function readCache(dir: string, commit: string): Promise<Cache> {
  const empty: Cache = { version: 1, commit, checks: {} };
  const file = join(dir, baseRunFile(commit));
  try {
    const parsed = CacheSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
    if (!parsed.success || parsed.data.commit !== commit) return empty;
    const now = new Date();
    await utimes(file, now, now).catch(() => undefined);
    return parsed.data;
  } catch {
    return empty;
  }
}

/** Writes the file in one step, through a temporary file renamed over it, then keeps only the most recently used commits' files. */
async function writeCache(dir: string, cache: Cache): Promise<void> {
  await mkdir(dir, { recursive: true });
  const temporary = join(dir, `${baseRunFile(cache.commit)}.${String(process.pid)}.${randomUUID()}`);
  await writeFile(temporary, JSON.stringify(cache));
  await rename(temporary, join(dir, baseRunFile(cache.commit)));
  const kept = await Promise.all(
    (await readdir(dir))
      .filter((name) => KEPT_FILE.test(name))
      .map(async (name) => ({ name, used: await stat(join(dir, name)).then((found) => found.mtimeMs, () => 0) })),
  );
  for (const { name } of kept.toSorted((one, other) => other.used - one.used).slice(KEPT_COMMITS)) await rm(join(dir, name), { force: true });
}

/**
 * The folder the runs on base commits are kept in for every checkout of one
 * repo: its worktrees share the repo's git folder, so a new worktree, or a
 * rebase onto a base commit another checkout ran on, reads what was found
 * there. Each `.zita/` of the repo has its own: findings name files from it.
 */
export function baseRunsHome(gitRoot: string, zitaDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const common = realpathSync(resolve(gitRoot, git(gitRoot, ["rev-parse", "--git-common-dir"]).trim()));
  const inside = relative(realpathSync(gitRoot), realpathSync(dirname(zitaDir)));
  // A repo's git folder is its `.git`, in its main checkout; a bare repo's is the repo itself.
  const owner = basename(common) === ".git" ? dirname(common) : common;
  return join(zitaHome(env), "base-runs", repoKey(owner), ...(inside === "" ? [] : [createHash("sha256").update(inside).digest("hex").slice(0, 12)]));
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

/** What an older zita kept in zita's folder for the checkout: the runs are now kept for the whole repo. */
const OLD_KEPT_FILE = "base-run.json";

/** Removes the copies a killed gate left in `stateDir`, and the file an older zita kept there. A copy another gate is using now is young, and stays. */
async function removeLeftBehind(stateDir: string, now = Date.now()): Promise<void> {
  await rm(join(stateDir, OLD_KEPT_FILE), { force: true });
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

/** No copy takes more made files than this: a glob that names a whole folder of them is not followed. */
const MAX_MADE_FILES = 2000;

/**
 * Gives the copy at `root` the files of the working tree that a tool made and
 * no commit holds: those git ignores among the files `.zita/roles.json` says
 * no check reads (generated types, say). The code of the base commit imports
 * them as today's does: without them a type that comes from one does not
 * resolve there, and a check that reads types finds something else on the
 * base commit than on the same code here. A file the commit holds is left as
 * the commit has it.
 */
async function copyMade(gitRoot: string, root: string, inside: string, unread: readonly string[]): Promise<void> {
  if (unread.length === 0) return;
  const specs = unread.map((glob) => `:(glob)${inside === "" ? glob : `${inside.split(sep).join("/")}/${glob}`}`);
  let listed: string[];
  try {
    listed = git(gitRoot, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...specs]).split("\0").filter((path) => path !== "");
  } catch {
    return; // a glob git cannot read as a pathspec: the copy is as it was before
  }
  for (const path of listed.slice(0, MAX_MADE_FILES)) {
    try {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await cp(join(gitRoot, path), join(root, path), { force: false, errorOnExist: false });
    } catch {
      // Gone since it was listed: the copy goes without it.
    }
  }
}

/**
 * Runs `use` on a copy of `commit`: a git repo of its own in zita's folder
 * for the checkout, holding that commit's files, the `.zita/` of the working
 * tree in place of the commit's, and links to the folders that `.zita/` says
 * packages are installed in (`projects.<p>.installed`), as the push gates'
 * copy has them, and the made files of the working tree no commit holds
 * (`copyMade`). It reads the objects of the repo at `gitRoot` and writes nothing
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
    const roles = await readRoleMap(zitaDir);
    const inside = relative(realpathSync(gitRoot), realpathSync(dirname(zitaDir)));
    return await untied(gitRoot, async () => {
      git(root, ["init", "-q", `--object-format=${format}`], NO_MACHINE_CONFIG);
      // The copy borrows the repo's objects: nothing is fetched or copied.
      await writeFile(join(root, ".git", "objects", "info", "alternates"), `${objects}\n`);
      git(root, ["read-tree", commit], NO_MACHINE_CONFIG);
      git(root, ["checkout-index", "-a", "-u", "-q"], NO_MACHINE_CONFIG);
      const copyZita = join(root, inside, ".zita");
      await rm(copyZita, { recursive: true, force: true });
      await mkdir(dirname(copyZita), { recursive: true });
      await cp(zitaDir, copyZita, { recursive: true });
      await linkInstalled(gitRoot, root, installedIn(gitRoot, dirname(zitaDir), await readStack(zitaDir, roles), roles));
      await copyMade(gitRoot, root, inside, roles.unread);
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
  /** Where what it found is kept, and its lock: the repo's, which every checkout shares (`baseRunsHome`). Zita's folder for the checkout when not set, or when it says none. */
  keptIn?: (() => string | undefined) | undefined;
}

/** What one check found on the copy of the base commit, or why it did not run there. */
export type CopyAnswer = [check: string, answer: AtBase];

/**
 * Runs `checks` on a copy of `commit`, telling `tell` of each phase and step,
 * and gives each check's answer: what it found there, or why it did not run.
 * This is the part that takes long: it runs in a process of its own
 * (`base-run-child.ts`), never in pi's.
 */
export async function runOnCopy(
  place: BaselinePlace,
  commit: string,
  checks: readonly string[],
  tell: (event: BaseRunEvent) => void,
  testFiles?: readonly string[],
): Promise<CopyAnswer[]> {
  const steps = reportProgress((event) => tell({ kind: "step", event }));
  const progress: Progress = {
    step: steps.step.bind(steps),
    phase: (phase) => tell({ kind: "phase", phase }),
    // The copy reads its own installed programs: what runs there is what it says, not what the working tree foretold.
    plan: (phases) => tell({ kind: "planned", phases: [PHASES.copy, ...phases] }),
  };
  try {
    const run = await withBaseTree(place, commit, (copy) => runBaselineChecks(copy, new Set(checks), progress, testFiles));
    return checks.map((check): CopyAnswer => {
      const found = run.recorded.get(check);
      if (found !== undefined) return [check, { kind: "ran", findings: baseFindings(found) }];
      return [check, { kind: "failed", reason: run.notRecorded.find((off) => off.check === check)?.reason ?? "it did not run there" }];
    });
  } finally {
    steps.stop();
  }
}

/** What the process that runs on the copy is asked. */
export interface CopyRequest {
  place: BaselinePlace;
  commit: string;
  checks: string[];
  /** The files whose tests run there, in place of every test: see `testFilesOf`. */
  testFiles?: string[];
}

/** Where the process's code is: next to this file, as TypeScript under the tests and as JavaScript once built. */
function childUrl(): URL {
  return new URL(import.meta.url.endsWith(".ts") ? "./base-run-child.ts" : "./base-run-child.js", import.meta.url);
}

/**
 * Runs `runOnCopy` in a child process (`base-run-child.ts`), so pi's main
 * thread stays free: pi redraws, takes input, and shows each event as it
 * comes. A process that stops before it answers, or crashes, is an error
 * with what it said.
 */
async function inChild(request: CopyRequest, tell: (event: BaseRunEvent) => void): Promise<CopyAnswer[]> {
  const result = await askChild<CopyRequest, BaseRunEvent, CopyAnswer[]>(childUrl(), request, tell);
  if (result.kind === "answered") return result.answer;
  throw new Error(result.kind === "failed" ? result.reason : "the run was stopped");
}

/** A run on the base commit started before it is asked: `finish` waits for it, asked or not. */
export interface EarlyBaseRun {
  runner: BaseRunner;
  finish(): Promise<void>;
}

/**
 * Starts `runner` on `checks` now, before the sorter asks: the run on the
 * base commit then runs beside the change's checks. Each later ask is
 * answered from that run; a check it did not cover runs after it, as before.
 */
export function startedEarly(runner: BaseRunner, checks: readonly string[]): EarlyBaseRun {
  const early = runner(checks).catch((): ReadonlyMap<string, AtBase> => new Map());
  return {
    runner: async (asked, files) => {
      const answered = await early;
      const rest = asked.filter((check) => !answered.has(check));
      const more = rest.length === 0 ? new Map<string, AtBase>() : await runner(rest, files);
      return new Map(asked.flatMap((check) => {
        const answer = answered.get(check) ?? more.get(check);
        return answer === undefined ? [] : [[check, answer] as const];
      }));
    },
    finish: async () => {
      await early;
    },
  };
}

/**
 * The files whose tests the checks that read the tests run on the base
 * commit: the files of their findings the sorter asks about, a failed test's
 * file or a changed file's. Not set, every test runs: none of those checks is
 * asked, a finding of theirs is on no file, or the sorter names no files.
 */
export function testFilesOf(checks: readonly string[], files: AskedFiles | undefined): string[] | undefined {
  const reading = checks.filter((check) => READS_TESTS.has(check));
  if (reading.length === 0 || files === undefined) return undefined;
  const named = reading.flatMap((check) => files.get(check) ?? [""]);
  return named.includes("") ? undefined : [...new Set(named)].toSorted();
}

/**
 * The run on the base commit for one checkout. A check kept for this commit,
 * fingerprint, and what the copy reads from this checkout (`copyKey`) is
 * answered from the file, whichever checkout kept it; the others run together on one
 * copy of the commit, in a process of their own. A check that reads the
 * tests runs there only the tests of the files the sorter asks about
 * (`testFilesOf`), and is kept for those files only. A copy that cannot be made,
 * a check that does not run there, or a process that crashes, is a failure
 * with its reason, never a clean answer.
 *
 * One gate at a time runs on a repo's base commit: a gate that needs the
 * run while another holds its lock waits for it, says so, and reads what it
 * kept. A lock whose holder is gone is taken over. The run itself is one of
 * the host's check runs: it takes a run slot before its process starts, and
 * waits in the queue while every slot is held (`run-slots.ts`).
 */
export function baseRunner(setup: BaseRunSetup): BaseRunner {
  return async (checks, files) => {
    const answers = new Map<string, AtBase>();
    const fail = (missing: readonly string[], reason: string) => {
      for (const check of missing) answers.set(check, { kind: "failed", reason });
      return answers;
    };
    let commit: string;
    let copy: string;
    try {
      commit = setup.commit();
      copy = await copyKey(setup.zitaDir);
    } catch (error) {
      return fail(checks, `the base commit could not be read (${error instanceof Error ? error.message : String(error)})`);
    }
    const keptIn = setup.keptIn?.() ?? setup.stateDir;
    const testFiles = testFilesOf(checks, files);
    /** What a check is kept by: its fingerprint, what the copy reads from this checkout, and for one that reads the tests, the files whose tests it ran. */
    const keptBy = (check: string) =>
      `${setup.fingerprint(check)} from ${copy}${
        testFiles !== undefined && READS_TESTS.has(check) ? ` tests of ${createHash("sha256").update(JSON.stringify(testFiles)).digest("hex").slice(0, 16)}` : ""
      }`;
    /** The checks not answered from the file, and what the file holds. */
    const unanswered = async () => {
      const cache = await readCache(keptIn, commit);
      const missing: string[] = [];
      for (const check of checks) {
        const kept = cache.checks[check];
        if (kept !== undefined && kept.fingerprint === keptBy(check)) answers.set(check, { kind: "ran", findings: kept.findings });
        else missing.push(check);
      }
      return { cache, missing };
    };
    if ((await unanswered()).missing.length === 0) return answers;
    const tell = setup.tell ?? (() => undefined);
    let lock: Awaited<ReturnType<typeof lockBaseRun>>;
    try {
      await mkdir(keptIn, { recursive: true });
      lock = await lockBaseRun(keptIn, commit, () => tell({ kind: "waiting", commit }));
    } catch (error) {
      tell({ kind: "ended" });
      return fail(checks.filter((check) => !answers.has(check)), `the run on the base commit could not be locked (${error instanceof Error ? error.message : String(error)})`);
    }
    try {
      if (lock.waited) tell({ kind: "ended" });
      // Read again: the gate that held the lock may have run what this one needs.
      const { cache, missing } = await unanswered();
      if (missing.length === 0) return answers;
      // Nothing kept for a check on this commit, or kept for other tests' files: a first run. Else what was kept was found with other definitions.
      const why = missing.some((check) => cache.checks[check]?.fingerprint.startsWith(setup.fingerprint(check)) ?? true) ? "first" : "changed";
      let ran: CopyAnswer[];
      let slot: RunSlot | null = null;
      try {
        // A run of its own on the host: it waits for a slot before its process starts.
        slot = await takeRunSlot((position) => tell({ kind: "queued", commit, position }));
        tell({ kind: "begun", commit, why, phases: [PHASES.copy, ...(await baselinePhases(setup.zitaDir, new Set(missing)))] });
        tell({ kind: "phase", phase: PHASES.copy });
        const { gitRoot, zitaDir, stateDir } = setup;
        // The tests' files, only when a check that reads them still runs.
        const runsTests = testFiles !== undefined && missing.some((check) => READS_TESTS.has(check));
        ran = await inChild({ place: { gitRoot, zitaDir, stateDir }, commit, checks: missing, ...(runsTests ? { testFiles } : {}) }, tell);
      } catch (error) {
        return fail(missing, `the copy of the base commit could not be checked (${error instanceof Error ? error.message : String(error)})`);
      } finally {
        await slot?.release();
        tell({ kind: "ended" });
      }
      const kept: Cache["checks"] = {};
      for (const [check, answer] of ran) {
        answers.set(check, answer);
        if (answer.kind === "ran") kept[check] = { fingerprint: keptBy(check), findings: [...answer.findings] };
      }
      // Read again: another base commit's writer may have pruned the file since.
      if (Object.keys(kept).length > 0) {
        const latest = await readCache(keptIn, commit);
        await writeCache(keptIn, { ...latest, checks: { ...latest.checks, ...kept } });
      }
      return answers;
    } finally {
      await lock.release();
    }
  };
}
