/**
 * `zita baseline`: a person records what is already wrong in
 * `.zita/baseline.json`.
 *
 *   zita baseline                         records every applied check, over the whole repo
 *   zita baseline --check <ID>            records one check again, such as a stale one
 *   zita baseline --shrink                removes the entries that no longer hold; never adds
 *   zita baseline --add <id> --reason <text>  adds one finding, by its ID, with a reason
 *
 * Each says on stderr what it is doing while it runs, unless `--quiet`; the
 * summary it prints at the end is on stdout.
 *
 * The same in pi as `/zita baseline`. The command line refuses it in the
 * agent's shell: only a person writes the baseline.
 */
import {
  bothSidesHave,
  compareCheckIds,
  compareText,
  entriesByKey,
  entryKey,
  entryOf,
  fileLabel,
  findingCount,
  fingerprintOf,
  plural,
  readBaseline,
  writeBaseline,
  type Baseline,
  type BaselineEntry,
  type BaselineRead,
  type BaselineSection,
} from "./baseline.ts";
import { runBaselineChecks, type BaselinePlace, type BaselineRun } from "./baseline-run.ts";
import { CHECKS, findCheck, isCheckId } from "./checks.ts";
import { repoHome } from "./home.ts";
import { describeStatus, resolveStatus } from "./status.ts";
import { keyOf } from "./turn-end/disputes.ts";
import { findingId, identityOf, type CheckFinding } from "./turn-end/findings.ts";
import { headCommit, uncommittedFiles } from "./turn-end/git-repo.ts";
import { dirname } from "node:path";
import { SILENT, type Progress } from "./progress.ts";
import { describeQueued, takeRunSlot, type RunSlot } from "./run-slots.ts";

/** How the command is asked for, after its name. */
export const BASELINE_USAGE = "baseline [--check <ID> | --shrink | --add <id> --reason <text>] [--quiet]";

/** What the arguments ask for. */
export type BaselineRequest =
  | { kind: "record" }
  | { kind: "check"; check: string }
  | { kind: "shrink" }
  | { kind: "add"; id: string; reason: string };

/**
 * Reads the arguments after `baseline`: the request and whether it says
 * nothing while it runs, or why they are not the command's. `--quiet` may come
 * anywhere before `--reason`, whose text is the rest. `command` is how the
 * person typed it: `zita` or `/zita`.
 */
export function readBaselineArgs(args: readonly string[], command = "zita"): { request: BaselineRequest; quiet: boolean } | { problem: string } {
  const reasonAt = args.indexOf("--reason");
  const options = reasonAt === -1 ? args : args.slice(0, reasonAt);
  const rest = args.slice(options.length);
  const request = readRequest([...options.filter((arg) => arg !== "--quiet"), ...rest], command);
  return "problem" in request ? request : { request, quiet: options.includes("--quiet") };
}

function readRequest(args: readonly string[], command: string): BaselineRequest | { problem: string } {
  const [first, second, third, ...rest] = args;
  if (first === undefined) return { kind: "record" };
  if (first === "--shrink" && args.length === 1) return { kind: "shrink" };
  if (first === "--check" && second !== undefined && args.length === 2) return { kind: "check", check: second.toUpperCase() };
  if (first === "--add") {
    const reason = third === "--reason" ? rest.join(" ").trim() : "";
    if (second === undefined || second.startsWith("--")) return { problem: "--add needs a finding's ID and a reason: `--add <id> --reason <text>`." };
    if (reason === "") return { problem: "--add needs a reason: `--add <id> --reason <text>`." };
    return { kind: "add", id: second, reason };
  }
  return { problem: `Usage: ${command} ${BASELINE_USAGE}` };
}

/** Where the baseline lives, the baseline as it stands, and what to say of each step while the checks run. */
interface Place extends BaselinePlace {
  read: BaselineRead;
  progress: Progress;
}

type Result = { text: string } | { error: string };

const named = (check: string) => `${check} ${findCheck(check)?.name ?? ""}`.trimEnd();
const WORST_FILES = 3;
const TEXT_MAX = 160;
const ALL_CHECKS: ReadonlySet<string> = new Set(CHECKS.map((check) => check.id));

/** What an entry shows of its finding: the flagged code, or the message, on one line and kept short. */
function shownText(finding: CheckFinding): string {
  const text = keyOf(finding).text.replaceAll(/\s+/gu, " ");
  return text.length <= TEXT_MAX ? text : `${text.slice(0, TEXT_MAX - 1)}…`;
}

/** A check's entries from its findings: one per identity, counted. A reason given before stays on its entry. */
function entriesOf(findings: readonly CheckFinding[], before: BaselineSection | undefined): BaselineEntry[] {
  const entries = new Map<string, BaselineEntry>();
  const recorded = before === undefined ? new Map<string, BaselineEntry>() : entriesByKey(before);
  for (const finding of findings) {
    const { file, subjectHash } = identityOf(finding);
    const key = entryKey({ file, subjectHash });
    const known = entries.get(key);
    if (known !== undefined) known.count += 1;
    else {
      const reason = recorded.get(key)?.reason;
      entries.set(key, { file, subjectHash, count: 1, ...(reason === undefined ? {} : { reason }), text: shownText(finding) });
    }
  }
  return [...entries.values()];
}

/** A summary line per recorded check, with its worst files. */
function summarize(baseline: Baseline, checks: readonly string[]): string[] {
  return checks.toSorted(compareCheckIds).flatMap((check) => {
    const section = baseline.checks[check];
    if (section === undefined) return [];
    const count = findingCount(section);
    if (count === 0) return [`- ${named(check)}: nothing`];
    const perFile = new Map<string, number>();
    for (const entry of section.entries) perFile.set(entry.file, (perFile.get(entry.file) ?? 0) + entry.count);
    const worst = [...perFile]
      .toSorted(([leftFile, left], [rightFile, right]) => right - left || compareText(leftFile, rightFile))
      .slice(0, WORST_FILES)
      .map(([file, found]) => `${fileLabel(file)} ${String(found)}`);
    return [`- ${named(check)}: ${plural(count, "finding")} in ${plural(perFile.size, "file")}; worst: ${worst.join(", ")}`];
  });
}

function describeNotRecorded(run: BaselineRun, kept: ReadonlySet<string>): string[] {
  if (run.notRecorded.length === 0) return [];
  return [
    "Not recorded:",
    ...run.notRecorded
      .toSorted((left, right) => compareCheckIds(left.check, right.check))
      .map((off) => `- ${named(off.check)}: ${off.reason}${kept.has(off.check) ? " (its earlier entries are kept)" : ""}`),
  ];
}

/** The baseline to start from: the file, or for a conflicted one the entries both sides have. Null when there is none. */
function startingPoint(read: BaselineRead, current: ReadonlyMap<string, string> = new Map()): Baseline | null {
  switch (read.kind) {
    case "valid":
      return read.baseline;
    case "conflicted":
      return bothSidesHave(read.sides[0], read.sides[1], current);
    case "missing":
    case "invalid":
      return null;
  }
}

/** Each recorded check's section, as this run found it. */
function sectionsOf(run: BaselineRun, before: Baseline | null, commit: string | null): Record<string, BaselineSection> {
  return Object.fromEntries(
    [...run.recorded].map(([check, findings]) => [
      check,
      { commit, fingerprint: fingerprintOf(check, run.definitions), entries: entriesOf(findings, before?.checks[check]) },
    ]),
  );
}

/**
 * Why a recording would be wrong here, or null: a check is stamped with
 * HEAD's commit, so the code it reads must be HEAD's. `.zita/` may differ.
 */
function uncommitted(place: Place): string | null {
  const files = uncommittedFiles(dirname(place.zitaDir));
  if (files.length === 0) return null;
  const shown = files.slice(0, WORST_FILES).map((line) => `  ${line}`);
  return [
    `Not recorded: ${plural(files.length, "file")} outside .zita/ ${files.length === 1 ? "differs" : "differ"} from the last commit, and a check is recorded at a commit. Commit or stash them first:`,
    ...shown,
    ...(files.length > shown.length ? [`  and ${String(files.length - shown.length)} more`] : []),
  ].join("\n");
}

/**
 * Runs the checks over the whole repo in one of the host's run slots
 * (`run-slots.ts`). When every slot is held it waits its turn first, before
 * anything is loaded, and says so: each place in the queue is a step, which
 * ends when the run moves up or gets its slot.
 */
async function checkWhole(place: BaselinePlace, ids: ReadonlySet<string>, progress: Progress): Promise<BaselineRun> {
  /** The steps of the wait, one per place in the queue, each ended by `done`. */
  const steps: { done: () => void; step: Promise<void> }[] = [];
  let slot: RunSlot;
  try {
    slot = await takeRunSlot((position) => {
      steps.at(-1)?.done();
      const { promise, resolve } = Promise.withResolvers<void>();
      steps.push({ done: resolve, step: progress.step(describeQueued(position), () => promise) });
    });
  } finally {
    steps.at(-1)?.done();
    await Promise.all(steps.map(({ step }) => step));
  }
  try {
    return await runBaselineChecks(place, ids, progress);
  } finally {
    await slot.release();
  }
}

/** `zita baseline`: every applied check, over the whole repo. Keeps the earlier entries of a check that could not run. */
async function record(place: Place): Promise<Result> {
  const dirty = uncommitted(place);
  if (dirty !== null) return { error: dirty };
  const run = await checkWhole(place, ALL_CHECKS, place.progress);
  const before = startingPoint(place.read);
  const off = new Set(run.notRecorded.map((entry) => entry.check));
  const kept = Object.entries(before?.checks ?? {}).filter(([check]) => off.has(check));
  const baseline: Baseline = { version: 1, checks: { ...Object.fromEntries(kept), ...sectionsOf(run, before, headCommit(place.gitRoot)) } };
  const file = await writeBaseline(place.zitaDir, baseline);
  return {
    text: [
      `Recorded ${plural(run.recorded.size, "check")} in ${file}, every file read as new:`,
      ...summarize(baseline, [...run.recorded.keys()]),
      ...describeNotRecorded(run, new Set(kept.map(([check]) => check))),
      "",
      "Commit the file. `zita baseline --shrink` removes what gets fixed.",
    ].join("\n"),
  };
}

/** `zita baseline --check <ID>`: one check, recorded again; the others stay as they are. */
async function recordOne(place: Place, check: string): Promise<Result> {
  if (!isCheckId(check)) return { error: `${check} is not a zita check ID.` };
  const dirty = uncommitted(place);
  if (dirty !== null) return { error: dirty };
  const run = await checkWhole(place, new Set([check]), place.progress);
  if (!run.recorded.has(check)) {
    const why = run.notRecorded.find((off) => off.check === check)?.reason ?? "it is not applied in .zita/checks.json";
    return { error: `${named(check)} was not recorded: ${why}.${place.read.kind === "missing" ? "" : " The baseline is unchanged."}` };
  }
  const before = startingPoint(place.read);
  const baseline: Baseline = { version: 1, checks: { ...before?.checks, ...sectionsOf(run, before, headCommit(place.gitRoot)) } };
  const file = await writeBaseline(place.zitaDir, baseline);
  return { text: [`Recorded ${named(check)} again in ${file}:`, ...summarize(baseline, [check])].join("\n") };
}

/** A recorded check's entries, each at most at the count found today. Never a new entry or a higher count. */
function shrunk(section: BaselineSection, today: readonly CheckFinding[]): BaselineSection {
  const found = entriesByKey({ ...section, entries: entriesOf(today, undefined) });
  const entries = section.entries.flatMap((entry) => {
    const count = Math.min(entry.count, found.get(entryKey(entry))?.count ?? 0);
    return count === 0 ? [] : [{ ...entry, count }];
  });
  return { ...section, entries };
}

/** `zita baseline --shrink`: each entry at most what the check finds today. A merge conflict keeps what both sides have first. */
async function shrink(place: Place): Promise<Result> {
  const { read } = place;
  if (read.kind === "missing") return { error: `There is no ${read.file} to shrink. \`zita baseline\` records one.` };
  if (read.kind === "invalid") return { error: `${read.file} is invalid: ${read.problem}. \`zita baseline\` records it again.` };
  const recorded = read.kind === "valid" ? read.baseline.checks : { ...read.sides[0].checks, ...read.sides[1].checks };
  const run = await checkWhole(place, new Set(Object.keys(recorded)), place.progress);
  const current = new Map(Object.keys(recorded).map((check) => [check, fingerprintOf(check, run.definitions)]));
  const before = read.kind === "valid" ? read.baseline : bothSidesHave(read.sides[0], read.sides[1], current);
  const removed: string[] = [];
  const kept: string[] = [];
  const checks: Record<string, BaselineSection> = {};
  for (const [check, section] of Object.entries(before.checks).toSorted(([left], [right]) => compareCheckIds(left, right))) {
    const today = run.recorded.get(check);
    // A stale check's findings come from another definition: they cannot say which entries still hold.
    const why =
      today === undefined
        ? (run.notRecorded.find((off) => off.check === check)?.reason ?? "it is not applied in .zita/checks.json")
        : section.fingerprint === current.get(check)
          ? null
          : `stale: its definition changed since it was recorded; \`zita baseline --check ${check}\` records it again`;
    if (today === undefined || why !== null) {
      checks[check] = section;
      kept.push(`- ${named(check)}: ${why ?? ""}`);
      continue;
    }
    checks[check] = shrunk(section, today);
    const gone = findingCount(section) - findingCount(checks[check]);
    if (gone > 0) removed.push(`- ${named(check)}: ${plural(gone, "finding")} fewer, ${String(findingCount(checks[check]))} left`);
  }
  const file = await writeBaseline(place.zitaDir, { version: 1, checks });
  return {
    text: [
      ...(read.kind === "conflicted" ? ["The merge conflict is settled: only the entries both sides had are kept."] : []),
      removed.length === 0 ? `Nothing to remove from ${file}: every entry still holds.` : `Shrank ${file}:`,
      ...removed,
      ...(kept.length > 0 ? ["Not shrunk, kept as they were:", ...kept] : []),
    ].join("\n"),
  };
}

/** `zita baseline --add <id> --reason <text>`: one finding found today, by its ID, added to its recorded check with the reason. */
async function add(place: Place, id: string, reason: string): Promise<Result> {
  const { read } = place;
  if (isCheckId(id.toUpperCase()))
    return { error: `--add takes one finding's ID, not a check ID: the ID in brackets after a finding, at turn end and in \`zita check\`. \`zita baseline --check ${id.toUpperCase()}\` records a whole check again.` };
  if (read.kind === "missing") return { error: `There is no ${read.file} yet. \`zita baseline\` records one first.` };
  if (read.kind === "invalid") return { error: `${read.file} is invalid: ${read.problem}. \`zita baseline\` records it again.` };
  if (read.kind === "conflicted") return { error: `${read.file} has merge conflict markers. \`zita baseline --shrink\` settles it first.` };
  const before = read.baseline;
  const run = await checkWhole(place, ALL_CHECKS, place.progress);
  const matching = [...run.recorded.values()].flat().filter((finding) => findingId(identityOf(finding)) === id);
  const [entry] = entriesOf(matching, undefined);
  const check = matching[0]?.check;
  if (entry === undefined || check === undefined)
    return { error: `No finding today has the ID ${id}. A finding's ID shows in brackets after it, at turn end and in \`zita check\`.` };
  const section = before.checks[check];
  if (section === undefined)
    return { error: `${named(check)} has no baseline yet: \`zita baseline --check ${check}\` records it, with every finding it has today.` };
  const known = entryOf(section, entry);
  if (known !== undefined && known.count >= entry.count)
    return { error: `The baseline already holds ${id} (${named(check)}, ${fileLabel(entry.file)}): nothing to add.` };
  const added: BaselineEntry = { ...entry, reason };
  const entries = [...section.entries.filter((other) => other !== known), added];
  const file = await writeBaseline(place.zitaDir, { ...before, checks: { ...before.checks, [check]: { ...section, entries } } });
  return {
    text: `Added ${id} to ${named(check)} in ${file} (${fileLabel(added.file)}: ${added.text}), with the reason “${reason}”. /zita status shows it.`,
  };
}

/** Runs `baseline` for the repo holding `cwd`, as a person, telling `progress` of each step. Returns what to print, or why it cannot run. */
export async function runBaseline(cwd: string, request: BaselineRequest, progress: Progress = SILENT): Promise<Result> {
  const status = await resolveStatus(cwd);
  if (status.state !== "active") return { error: `${describeStatus(status)} There is no baseline to write.` };
  const place: Place = {
    gitRoot: status.gitRoot,
    zitaDir: status.zitaDir,
    stateDir: repoHome(status.gitRoot),
    read: await readBaseline(status.zitaDir),
    progress,
  };
  switch (request.kind) {
    case "record":
      return record(place);
    case "check":
      return recordOne(place, request.check);
    case "shrink":
      return shrink(place);
    case "add":
      return add(place, request.id, request.reason);
  }
}
