/**
 * Old, new and drift (ADR decision 19): what `.zita/baseline.json` does with
 * a run's findings at turn end, commit and push.
 *
 * - **Old**: the finding matches an entry that still holds at the base commit
 *   (where the branch left the default branch). It leaves the run: counted,
 *   never listed, never put to the agent.
 * - **New**: the change made it. It stays in the run, and blocks when its
 *   check blocks.
 * - **Drift**: in neither. It reached the default branch after the baseline
 *   was recorded. It is shown to a person and never blocks.
 *
 * A check whose definition changed since it was recorded (stale), and a check
 * the baseline has no section for, are not sorted: their findings are shown
 * and never block, until a person records the check again.
 *
 * Whether an entry holds at the base commit is read from the base files
 * first: the flagged code is still in the file there, or the named file and
 * name still exist there. Only what the files cannot tell is asked of a run
 * of the check on the base commit (`AtBase`): a finding the baseline does not
 * hold, and a measure's value there.
 *
 * With no valid baseline nothing is sorted: every finding counts as new, as
 * on a repo that never recorded one.
 */
import { compareCheckIds, entryKey, plural, referTo, type Baseline, type BaselineEntry, type BaselineRead } from "../baseline.ts";
// Read inside functions only: `baseline-run.ts` imports the engine, which imports this module.
import { RECORDED_IDS } from "../baseline-run.ts";
import { identityOf, measured, showFinding, subjectKey, type CheckFinding } from "./findings.ts";
import type { Repo } from "./repo.ts";
import { CHECK_FAILED, type CheckRun } from "./run.ts";

/** One finding identity a check has on the base commit, with how many findings share it. */
export interface BaseFinding {
  /** Relative to the folder holding `.zita/`; empty for a finding with no file. */
  file: string;
  subjectHash: string;
  count: number;
  /** A measure's named thing and its value there. As the kept file reads it back. */
  measure?: { name: string; value: number } | undefined;
}

/** What one check finds on the base commit, or why it could not run there. */
export type AtBase = { kind: "ran"; findings: readonly BaseFinding[] } | { kind: "failed"; reason: string };

/** Per check asked, the files of its findings the base files could not settle: "" for a finding on no file. */
export type AskedFiles = ReadonlyMap<string, readonly string[]>;

/** Runs checks on the base commit: per check asked for, what it finds there. `files` says what the sorter asks about: a check that reads the tests runs only those files' tests there. */
export type BaseRunner = (checks: readonly string[], files?: AskedFiles) => Promise<ReadonlyMap<string, AtBase>>;

/** Why a finding is shown to a person and never blocks. */
export type ShownWhy = "drift" | "stale" | "not-recorded";

/** A finding kept out of the run and shown to a person: it never blocks and is never put to the agent. */
export interface Shown {
  finding: CheckFinding;
  why: ShownWhy;
}

/** How many of one check's sorted findings are old (quiet), new (still in the run) and drift (shown). */
export interface SortCount {
  check: string;
  old: number;
  new: number;
  drift: number;
}

/** A `.zita/baseline.json` that counts as none: missing, invalid, or with merge conflict markers. */
export type NoBaseline = Exclude<BaselineRead, { kind: "valid" }>;

/** What the baseline did with a run's findings. */
export type BaselineUse =
  /** No valid baseline: nothing was sorted, every finding counts as new. */
  | { kind: "none"; read: NoBaseline }
  | {
      kind: "sorted";
      /** One line per check with a sorted finding, written once when the run is sorted. */
      counts: readonly SortCount[];
      shown: readonly Shown[];
      /** The checks that could not run on the base commit: there, what the baseline does not hold counts as new. */
      baseRunFailed: readonly { check: string; reason: string }[];
    };

/** What the sorter reads besides the run. */
export interface SortInputs {
  baseline: Baseline;
  /** The fingerprint of a check's definition as it is now. */
  fingerprint(check: string): string;
  /** The change: the working tree and the base commit. */
  repo: Repo;
  /** Asked once, and only for the checks the base files cannot settle. */
  atBase: BaseRunner;
}

/**
 * TST-8 counts the statements the change added that no test runs. It is about
 * the change alone, though the same check has a finding a baseline records
 * (a file no test runs).
 */
const aboutTheChange = (finding: CheckFinding) => finding.check === "TST-8" && finding.subject.kind === "measure";

/**
 * Whether a baseline records this finding, so it can be sorted: one from a
 * rule, lint or the type check, a code scan's, or a single-run check's that
 * reads more than the change. Never a judged verdict, a push gate's finding,
 * or one that says its check did not run.
 */
export function isRecorded(finding: CheckFinding): boolean {
  if (finding.message.startsWith(CHECK_FAILED) || finding.judged !== undefined) return false;
  if (finding.source !== undefined) return true;
  return RECORDED_IDS.has(finding.check) && !aboutTheChange(finding);
}

const strip = (text: string) => text.replaceAll(/\s+/gu, "");

/** Every folder that holds one of `files`. */
function foldersOf(files: readonly string[]): Set<string> {
  const folders = new Set<string>();
  for (const file of files) {
    for (let end = file.lastIndexOf("/"); end > 0 && !folders.has(file.slice(0, end)); end = file.lastIndexOf("/", end - 1)) folders.add(file.slice(0, end));
  }
  return folders;
}

/** What the sorter reads of the two trees. Each file is read and stripped once. */
interface Trees {
  /** A file's text now, and at the base commit; null when it is not there. */
  textNow(path: string): string | null;
  textAtBase(path: string): string | null;
  /** A file's text at the base commit with its whitespace stripped; null when it is not there. */
  strippedAtBase(path: string): string | null;
  /** Whether a file, or a folder holding files, is at this path in the working tree, and at the base commit. */
  existsNow(path: string): boolean;
  existsAtBase(path: string): boolean;
  /** The numbers of the lines the change added to a file. */
  added(path: string): ReadonlySet<number>;
  /** The lines the change removed from a file, whitespace stripped. */
  removed(path: string): readonly string[];
}

function treesOf(repo: Repo): Trees {
  const changed = new Set(repo.changedFiles.map((file) => file.path));
  const now = new Set(repo.files);
  const base = new Set(repo.filesAtBase);
  const [foldersNow, foldersAtBase] = [foldersOf(repo.files), foldersOf(repo.filesAtBase)];
  const once = <T>(read: (path: string) => T) => {
    const known = new Map<string, T>();
    return (path: string): T => {
      if (!known.has(path)) known.set(path, read(path));
      return known.get(path) as T;
    };
  };
  const textNow = once((path) => repo.read(path));
  // A file the change did not touch is at the base commit as it is now: no need to ask git for it.
  const textAtBase = once((path) => (now.has(path) && base.has(path) && !changed.has(path) ? (textNow(path) ?? repo.readAtBase(path)) : repo.readAtBase(path)));
  const added = new Map<string, Set<number>>();
  for (const line of repo.addedLines) {
    const lines = added.get(line.path) ?? new Set<number>();
    lines.add(line.line);
    added.set(line.path, lines);
  }
  const removed = new Map<string, string[]>();
  for (const line of repo.removedLines) {
    const lines = removed.get(line.path) ?? [];
    lines.push(strip(line.text));
    removed.set(line.path, lines);
  }
  return {
    textNow,
    textAtBase,
    strippedAtBase: once((path) => {
      const text = textAtBase(path);
      return text === null ? null : strip(text);
    }),
    existsNow: (path) => now.has(path) || foldersNow.has(path),
    existsAtBase: (path) => base.has(path) || foldersAtBase.has(path),
    added: (path) => added.get(path) ?? new Set(),
    removed: (path) => removed.get(path) ?? [],
  };
}

/** Whether a finding can be on the base commit, as far as the base files tell. */
type Presence = "there" | "gone" | "unknown";

/** Flagged code: there when the file at the base commit still holds it, whitespace aside. */
function codePresence(finding: CheckFinding, code: string, trees: Trees): Presence {
  if (finding.file === undefined) return "unknown";
  const base = trees.strippedAtBase(finding.file);
  return base !== null && base.includes(strip(code)) ? "there" : "gone";
}

/**
 * A whole-repo finding: gone when its file, or a file or folder it names, is
 * in the working tree and not at the base commit. There when they all are,
 * and each name the file's text holds now is in its text there too. A name
 * that is new in the text may be the tool's own word, so that case is unknown.
 */
function namedPresence(finding: CheckFinding, names: readonly string[], trees: Trees): Presence {
  const paths = [...(finding.file === undefined ? [] : [finding.file]), ...names].filter((path) => trees.existsNow(path));
  if (paths.some((path) => !trees.existsAtBase(path))) return "gone";
  if (finding.file === undefined) return "there";
  const now = trees.textNow(finding.file);
  const base = trees.textAtBase(finding.file);
  if (now === null || base === null) return "there";
  return names.every((name) => !now.includes(name) || base.includes(name)) ? "there" : "unknown";
}

/** Where the sorter puts a finding a baseline records. */
type Sorting = "old" | "new" | "drift";
type Put = (finding: CheckFinding, sorting: Sorting) => void;

/** A group of findings that waits for the run on the base commit. */
interface Pending {
  check: string;
  /** The file of the findings that wait: "" for findings on no file. */
  file: string;
  settle(atBase: AtBase): void;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group === undefined) groups.set(key(item), [item]);
    else group.push(item);
  }
  return groups;
}

/**
 * Flagged code and whole-repo findings of one check: one group per identity,
 * sorted by count against its entry. A group the base files cannot settle is
 * returned as pending.
 */
function sortCounted(check: string, findings: readonly CheckFinding[], entries: readonly BaselineEntry[], trees: Trees, put: Put): Pending[] {
  const byKey = new Map(entries.map((entry) => [entryKey(entry), entry]));
  const pending: Pending[] = [];
  for (const [key, group] of groupBy(findings, (finding) => entryKey(identityOf(finding)))) {
    const [first] = group;
    if (first === undefined) continue;
    const entry = byKey.get(key);
    const held = entry?.count ?? 0;
    // A person added it, with a reason: it holds whatever the base commit has.
    const vouched = entry?.reason !== undefined;
    const subject = first.subject;
    // Findings on lines the change added, beyond the lines it removed with the same code, were written by the change.
    let written: CheckFinding[] = [];
    if (subject.kind === "code" && first.file !== undefined) {
      const added = trees.added(first.file);
      const code = strip(subject.text);
      const onAdded = group.filter((finding) => finding.line !== undefined && added.has(finding.line));
      const moved = Math.min(onAdded.length, trees.removed(first.file).filter((line) => line.includes(code)).length);
      written = onAdded.slice(moved);
    }
    const rest = group.filter((finding) => !written.includes(finding));
    /** `onBase`: how many findings of this identity the check has on the base commit. */
    const settle = (onBase: number) => {
      const old = vouched ? Math.min(rest.length, held) : Math.min(rest.length, held, onBase);
      const drift = Math.max(0, Math.min(rest.length, onBase) - old);
      rest.forEach((finding, index) => {
        if (index < old) put(finding, "old");
        else put(finding, index < old + drift ? "drift" : "new");
      });
      const covered = vouched ? Math.min(written.length, held - old) : 0;
      written.forEach((finding, index) => put(finding, index < covered ? "old" : "new"));
    };
    const presence = ((): Presence => {
      switch (subject.kind) {
        case "code":
          return codePresence(first, subject.text, trees);
        case "named":
          return namedPresence(first, subject.names, trees);
        case "measure":
          return "unknown";
      }
    })();
    if (rest.length === 0 || presence === "gone") settle(0);
    // The entry covers them all, and the base files say it still holds.
    else if (rest.length <= held && (vouched || presence === "there")) settle(rest.length);
    else
      pending.push({
        check,
        file: first.file ?? "",
        settle(atBase) {
          // With no run there, what the baseline holds stays old and the rest is new.
          if (atBase.kind === "failed") settle(Math.min(rest.length, held));
          else settle(atBase.findings.filter((found) => entryKey(found) === key).reduce((sum, found) => sum + found.count, 0));
        },
      });
  }
  return pending;
}

/**
 * The measures of one check: one group per named thing, each value compared
 * with its value on the base commit, which only the run there can give.
 * Every measure a baseline records is worse when higher.
 */
function sortMeasures(check: string, findings: readonly CheckFinding[], entries: readonly BaselineEntry[], trees: Trees, put: Put): Pending[] {
  const vouched = new Set(entries.filter((entry) => entry.reason !== undefined).map(entryKey));
  const unused = new Map(entries.map((entry) => [entryKey(entry), entry.count]));
  /** Uses one of an entry's count; false when none is left. */
  const take = (key: string): boolean => {
    const count = unused.get(key) ?? 0;
    if (count > 0) unused.set(key, count - 1);
    return count > 0;
  };
  const measures = findings.flatMap((finding) => (finding.subject.kind === "measure" ? [{ finding, name: finding.subject.name, value: finding.subject.value }] : []));
  const pending: Pending[] = [];
  for (const group of groupBy(measures, ({ finding, name }) => JSON.stringify([finding.file ?? "", name])).values()) {
    const [first] = group;
    if (first === undefined) continue;
    const file = first.finding.file ?? "";
    const keyAt = (value: number) => entryKey({ file, subjectHash: subjectKey(measured(first.name, value)) });
    // An entry a person added, with a reason, holds whatever the base commit has.
    const waiting = group.filter(({ finding, value }) => {
      const covered = vouched.has(keyAt(value)) && take(keyAt(value));
      if (covered) put(finding, "old");
      return !covered;
    });
    if (waiting.length === 0) continue;
    // A file that is not at the base commit has no value there.
    if (first.finding.file !== undefined && trees.existsNow(first.finding.file) && !trees.existsAtBase(first.finding.file)) {
      for (const { finding } of waiting) put(finding, "new");
      continue;
    }
    pending.push({
      check,
      file,
      settle(atBase) {
        if (atBase.kind === "failed") {
          for (const { finding, value } of waiting) put(finding, take(keyAt(value)) ? "old" : "new");
          return;
        }
        const onBase = atBase.findings
          .flatMap((found) => (found.file === file && found.measure?.name === first.name ? Array.from({ length: found.count }, () => found.measure?.value ?? 0) : []))
          .toSorted((one, other) => other - one);
        // Two things of one name in one file are paired worst with worst.
        waiting
          .toSorted((one, other) => other.value - one.value)
          .forEach(({ finding, value }, index) => {
            const before = onBase[index];
            // Worse than at the base commit, or not flagged there: the change made it.
            if (before === undefined || value > before) put(finding, "new");
            else put(finding, take(keyAt(value)) || take(keyAt(before)) ? "old" : "drift");
          });
      },
    });
  }
  return pending;
}

/** The run as it is when there is no valid baseline: nothing sorted, every finding counts as new. */
export function withoutBaseline(run: CheckRun, read: NoBaseline): CheckRun {
  return { ...run, baseline: { kind: "none", read } };
}

/**
 * Sorts the run's findings by the baseline. Old findings leave the run; drift
 * and the findings of a stale or unrecorded check leave it too and are kept
 * to be shown; new findings, and those a baseline never records, stay as they
 * are.
 */
export async function sortByBaseline(run: CheckRun, { baseline, fingerprint, repo, atBase }: SortInputs): Promise<CheckRun> {
  const sorted = new Map<CheckFinding, Sorting>();
  /** The findings of a stale or unrecorded check: out of the run, and not sorted. */
  const unsorted = new Map<CheckFinding, ShownWhy>();
  const put: Put = (finding, sorting) => sorted.set(finding, sorting);
  const trees = treesOf(repo);
  const pending: Pending[] = [];
  for (const [check, findings] of groupBy(run.findings.filter(isRecorded), (finding) => finding.check)) {
    const section = baseline.checks[check];
    const why: ShownWhy | null = section === undefined ? "not-recorded" : section.fingerprint === fingerprint(check) ? null : "stale";
    if (section === undefined || why !== null) {
      for (const finding of findings) unsorted.set(finding, why ?? "not-recorded");
      continue;
    }
    const measures = findings.filter((finding) => finding.subject.kind === "measure");
    const counted = findings.filter((finding) => finding.subject.kind !== "measure");
    pending.push(...sortCounted(check, counted, section.entries, trees, put), ...sortMeasures(check, measures, section.entries, trees, put));
  }
  const asked = [...new Set(pending.map((group) => group.check))];
  const files: AskedFiles = new Map([...groupBy(pending, (group) => group.check)].map(([check, groups]) => [check, [...new Set(groups.map((group) => group.file))]]));
  const answers = asked.length === 0 ? new Map<string, AtBase>() : await atBase(asked, files);
  const answerFor = (check: string): AtBase => answers.get(check) ?? { kind: "failed", reason: "it did not run there" };
  for (const group of pending) group.settle(answerFor(group.check));

  const counts = new Map<string, SortCount>();
  const shown: Shown[] = [];
  const show = (finding: CheckFinding, why: ShownWhy) => shown.push({ finding: { ...finding, blocking: false }, why });
  // In the run's order, so what is shown reads as the run would have.
  for (const finding of run.findings) {
    const why = unsorted.get(finding);
    if (why !== undefined) show(finding, why);
    const sorting = sorted.get(finding);
    if (sorting === undefined) continue;
    const count = counts.get(finding.check) ?? { check: finding.check, old: 0, new: 0, drift: 0 };
    count[sorting] += 1;
    counts.set(finding.check, count);
    if (sorting === "drift") show(finding, "drift");
  }
  return {
    ...run,
    // What stays: the new findings, and those a baseline never records.
    findings: run.findings.filter((finding) => !unsorted.has(finding) && (sorted.get(finding) ?? "new") === "new"),
    baseline: {
      kind: "sorted",
      counts: [...counts.values()].toSorted((one, other) => compareCheckIds(one.check, other.check)),
      shown,
      baseRunFailed: asked.flatMap((check) => {
        const answer = answerFor(check);
        return answer.kind === "failed" ? [{ check, reason: answer.reason }] : [];
      }),
    },
  };
}

/** How many findings of a group are listed before the rest is only counted. */
const LISTED = 10;

function listed(findings: readonly CheckFinding[]): string[] {
  return [...findings.slice(0, LISTED).map((finding) => `- ${showFinding(finding)}`), ...(findings.length > LISTED ? [`- and ${String(findings.length - LISTED)} more`] : [])];
}

const idsOf = (findings: readonly CheckFinding[]) => [...new Set(findings.map((finding) => finding.check))].toSorted(compareCheckIds).join(", ");

/**
 * The findings of the stale checks that found something in this run, told as
 * one line: their count, never the findings themselves. A whole baseline gone
 * stale holds thousands, and a list of them hides that the checks stopped
 * blocking.
 */
function describeStaleRun(findings: readonly CheckFinding[]): string {
  const checks = new Set(findings.map((finding) => finding.check)).size;
  return `zita: ${plural(findings.length, "finding")} of ${plural(checks, "stale check")} in the baseline (${idsOf(findings)}) never ${referTo(findings.length).blocks}: run \`zita baseline\` to record ${referTo(checks).it} again.`;
}

/** How each group of shown findings is told: what it is, and what a person does about it. */
function describeShown(why: ShownWhy, findings: readonly CheckFinding[]): string {
  const count = plural(findings.length, "finding");
  switch (why) {
    case "drift":
      return [`zita: drift, never blocking (${count}). They reached the default branch after the baseline was recorded. Fix one, or record it with \`zita baseline --add <id> --reason <text>\`:`, ...listed(findings)].join("\n");
    case "stale":
      return describeStaleRun(findings);
    case "not-recorded":
      return [`zita: not recorded in the baseline, never blocking (${count}: ${idsOf(findings)}). The baseline has no section for the check. \`zita baseline --check <ID>\` records it:`, ...listed(findings)].join("\n");
  }
}

const SHOWN_ORDER: readonly ShownWhy[] = ["drift", "stale", "not-recorded"];

/**
 * What a person is told of the findings the baseline kept out of the run,
 * one block per case: drift, stale checks (one line, with their count),
 * checks with no section, and checks that could not run on the base commit.
 * Old findings are not listed.
 */
export function describeSorted(use: BaselineUse | undefined): string[] {
  if (use?.kind !== "sorted") return [];
  const blocks = SHOWN_ORDER.flatMap((why) => {
    const findings = use.shown.filter((kept) => kept.why === why).map((kept) => kept.finding);
    return findings.length === 0 ? [] : [describeShown(why, findings)];
  });
  if (use.baseRunFailed.length === 0) return blocks;
  return [
    ...blocks,
    [
      `zita: ${plural(use.baseRunFailed.length, "check")} could not run on the base commit, so drift cannot be told from new there: what the baseline does not hold counts as new. \`zita baseline --add <id> --reason <text>\` records one finding:`,
      ...use.baseRunFailed.map((failed) => `- ${failed.check}: ${failed.reason}`),
    ].join("\n"),
  ];
}

/** Why every finding counts as new, said beside the findings that block: there is no valid baseline. Null when there is one. */
export function describeNoBaseline(use: BaselineUse | undefined): string | null {
  if (use?.kind !== "none") return null;
  const { read } = use;
  const told = (why: string, fix: string) => `No baseline: ${why}, so every finding counts as new. ${fix}`;
  switch (read.kind) {
    case "missing":
      return told(`there is no ${read.file}`, "`zita baseline` records what is already wrong.");
    case "invalid":
      return told(`${read.file} is invalid (${read.problem})`, "`zita baseline` records what is already wrong.");
    case "conflicted":
      return told(`${read.file} has merge conflict markers`, "`zita baseline --shrink` settles it.");
  }
}

/** What the findings log keeps of the baseline's part in a run. */
export function loggedBaseline(use: BaselineUse): Record<string, unknown> {
  if (use.kind === "none") return { state: use.read.kind };
  const checksOf = (why: ShownWhy) => [...new Set(use.shown.filter((kept) => kept.why === why).map((kept) => kept.finding.check))].toSorted(compareCheckIds);
  return { state: "used", counts: use.counts, stale: checksOf("stale"), notRecorded: checksOf("not-recorded"), baseRunFailed: use.baseRunFailed };
}
