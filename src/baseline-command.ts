/**
 * `zita baseline`: a person records what is already wrong in
 * `.zita/baseline.json`.
 *
 *   zita baseline                         records every applied check, over the whole repo
 *   zita baseline --check <ID>            records one check again, such as a stale one
 *   zita baseline --shrink                removes the entries that no longer hold; never adds
 *   zita baseline --add <id> --reason <text>  adds one finding, by its ID, with a reason
 *
 * The same in pi as `/zita baseline`. The command line refuses it in the
 * agent's shell: only a person writes the baseline.
 */
import {
  bothSidesHave,
  compareCheckIds,
  entryId,
  entryOf,
  findingCount,
  fingerprintOf,
  readBaseline,
  writeBaseline,
  type Baseline,
  type BaselineEntry,
  type BaselineRead,
  type BaselineSection,
} from "./baseline.ts";
import { runBaselineChecks, type BaselineRun } from "./baseline-run.ts";
import { CHECKS, findCheck } from "./checks.ts";
import { repoHome } from "./home.ts";
import { describeStatus, resolveStatus } from "./status.ts";
import { keyOf } from "./turn-end/disputes.ts";
import { findingId, identityOf, type CheckFinding } from "./turn-end/findings.ts";
import { headCommit } from "./turn-end/git-repo.ts";

/** How the command is asked for, on the command line and in pi. */
export const BASELINE_USAGE = "baseline [--check <ID> | --shrink | --add <id> --reason <text>]";

/** What the arguments ask for. */
export type BaselineRequest =
  | { kind: "record" }
  | { kind: "check"; check: string }
  | { kind: "shrink" }
  | { kind: "add"; id: string; reason: string };

/** Reads the arguments after `baseline`: the request, or why they are not the command's. */
export function readBaselineArgs(args: readonly string[]): BaselineRequest | { problem: string } {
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
  return { problem: `Usage: zita ${BASELINE_USAGE}` };
}

/** Where the baseline lives, and the baseline as it stands. */
interface Place {
  gitRoot: string;
  zitaDir: string;
  stateDir: string;
  read: BaselineRead;
}

type Result = { text: string } | { error: string };

const plural = (count: number, word: string) => `${String(count)} ${word}${count === 1 ? "" : "s"}`;
const named = (check: string) => `${check} ${findCheck(check)?.name ?? ""}`.trimEnd();
const WORST_FILES = 3;
const TEXT_MAX = 160;

/** What an entry shows of its finding: the flagged code, or the message, on one line and kept short. */
function shownText(finding: CheckFinding): string {
  const text = keyOf(finding).text.replaceAll(/\s+/gu, " ");
  return text.length <= TEXT_MAX ? text : `${text.slice(0, TEXT_MAX - 1)}…`;
}

/** A check's entries from its findings: one per identity, counted. A reason given before stays on its entry. */
function entriesOf(findings: readonly CheckFinding[], before: BaselineSection | undefined): BaselineEntry[] {
  const entries = new Map<string, BaselineEntry>();
  for (const finding of findings) {
    const { file, subjectHash } = identityOf(finding);
    const key = JSON.stringify([file, subjectHash]);
    const known = entries.get(key);
    if (known !== undefined) known.count += 1;
    else {
      const reason = before === undefined ? undefined : entryOf(before, { file, subjectHash })?.reason;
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
      .toSorted(([leftFile, left], [rightFile, right]) => right - left || leftFile.localeCompare(rightFile))
      .slice(0, WORST_FILES)
      .map(([file, found]) => `${file || "(no file)"} ${String(found)}`);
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
function startingPoint(read: BaselineRead, current: ReadonlyMap<string, string>): Baseline | null {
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

/** `zita baseline`: every applied check, over the whole repo. Keeps the earlier entries of a check that could not run. */
async function record(place: Place): Promise<Result> {
  const run = await runBaselineChecks(place.gitRoot, place.zitaDir, place.stateDir, new Set(CHECKS.map((check) => check.id)));
  const before = startingPoint(place.read, new Map());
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
  if (findCheck(check) === undefined) return { error: `${check} is not a zita check ID.` };
  const run = await runBaselineChecks(place.gitRoot, place.zitaDir, place.stateDir, new Set([check]));
  const found = run.recorded.get(check);
  if (found === undefined) {
    const why = run.notRecorded.find((off) => off.check === check)?.reason ?? "it is not applied in .zita/checks.json";
    return { error: `${named(check)} was not recorded: ${why}. ${place.read.kind === "missing" ? "" : "The baseline is unchanged."}`.trimEnd() };
  }
  const before = startingPoint(place.read, new Map());
  const baseline: Baseline = { version: 1, checks: { ...before?.checks, ...sectionsOf(run, before, headCommit(place.gitRoot)) } };
  const file = await writeBaseline(place.zitaDir, baseline);
  return { text: [`Recorded ${named(check)} again in ${file}:`, ...summarize(baseline, [check])].join("\n") };
}

/** `zita baseline --shrink`: each entry at most what the check finds today; never a new entry or a higher count. */
async function shrink(place: Place): Promise<Result> {
  if (place.read.kind === "missing") return { error: `There is no ${place.read.file} to shrink. \`zita baseline\` records one.` };
  if (place.read.kind === "invalid") return { error: `${place.read.file} is invalid: ${place.read.problem}. \`zita baseline\` records it again.` };
  const sides = place.read.kind === "conflicted" ? place.read.sides : null;
  const ids = new Set(Object.keys(place.read.kind === "valid" ? place.read.baseline.checks : { ...sides![0].checks, ...sides![1].checks }));
  const run = await runBaselineChecks(place.gitRoot, place.zitaDir, place.stateDir, ids);
  const current = new Map([...ids].map((check) => [check, fingerprintOf(check, run.definitions)]));
  const before = startingPoint(place.read, current)!;
  const removed: string[] = [];
  const checks: Record<string, BaselineSection> = {};
  for (const [check, section] of Object.entries(before.checks)) {
    const found = run.recorded.get(check);
    if (found === undefined) {
      checks[check] = section;
      continue;
    }
    const today = entriesOf(found, undefined);
    const entries = section.entries.flatMap((entry) => {
      const count = Math.min(entry.count, entryOf({ ...section, entries: today }, entry)?.count ?? 0);
      return count === 0 ? [] : [{ ...entry, count }];
    });
    const gone = findingCount(section) - entries.reduce((sum, entry) => sum + entry.count, 0);
    if (gone > 0) removed.push(`- ${named(check)}: ${plural(gone, "finding")} fewer, ${String(findingCount({ ...section, entries }))} left`);
    checks[check] = { ...section, entries };
  }
  const file = await writeBaseline(place.zitaDir, { version: 1, checks });
  const settled = sides === null ? [] : ["The merge conflict is settled: only the entries both sides had are kept."];
  const notRun = run.notRecorded.filter((off) => before.checks[off.check] !== undefined);
  return {
    text: [
      ...settled,
      removed.length === 0 ? `Nothing to remove from ${file}: every entry still holds.` : `Shrank ${file}:`,
      ...removed,
      ...(notRun.length > 0 ? ["Not shrunk, kept as they were:", ...notRun.map((off) => `- ${named(off.check)}: ${off.reason}`)] : []),
    ].join("\n"),
  };
}

/** `zita baseline --add <id> --reason <text>`: one finding found today, by its ID, added to its recorded check with the reason. */
async function add(place: Place, id: string, reason: string): Promise<Result> {
  if (place.read.kind === "missing") return { error: `There is no ${place.read.file} yet. \`zita baseline\` records one first.` };
  if (place.read.kind === "invalid") return { error: `${place.read.file} is invalid: ${place.read.problem}. \`zita baseline\` records it again.` };
  if (place.read.kind === "conflicted") return { error: `${place.read.file} has merge conflict markers. \`zita baseline --shrink\` settles it first.` };
  const before = place.read.baseline;
  const run = await runBaselineChecks(place.gitRoot, place.zitaDir, place.stateDir, new Set(CHECKS.map((check) => check.id)));
  const matching = [...run.recorded.values()].flat().filter((finding) => findingId(identityOf(finding)) === id);
  const [finding] = matching;
  if (finding === undefined)
    return { error: `No finding today has the ID ${id}. A finding's ID shows in brackets after it, at turn end and in \`zita check\`.` };
  const section = before.checks[finding.check];
  if (section === undefined)
    return { error: `${named(finding.check)} has no baseline yet: \`zita baseline --check ${finding.check}\` records it, with every finding it has today.` };
  const [entry] = entriesOf(matching, undefined);
  const known = entryOf(section, entry!);
  if (known !== undefined && known.count >= entry!.count)
    return { error: `The baseline already holds ${id} (${named(finding.check)}, ${entry!.file || "no file"}): nothing to add.` };
  const added: BaselineEntry = { ...entry!, reason };
  const entries = [...section.entries.filter((other) => other !== known), added];
  const file = await writeBaseline(place.zitaDir, { ...before, checks: { ...before.checks, [finding.check]: { ...section, entries } } });
  return {
    text: `Added ${entryId(finding.check, added)} to ${named(finding.check)} in ${file} (${added.file || "no file"}: ${added.text}), with the reason “${reason}”. /zita status shows it.`,
  };
}

/** Runs `baseline` for the repo holding `cwd`, as a person. Returns what to print, or why it cannot run. */
export async function runBaseline(cwd: string, request: BaselineRequest): Promise<Result> {
  const status = await resolveStatus(cwd);
  if (status.state !== "active") return { error: `${describeStatus(status)} There is no baseline to write.` };
  const place: Place = {
    gitRoot: status.gitRoot,
    zitaDir: status.zitaDir,
    stateDir: repoHome(status.gitRoot),
    read: await readBaseline(status.zitaDir),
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
