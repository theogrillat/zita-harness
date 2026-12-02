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
import { compareCheckIds, entryKey, plural, type BaselineEntry, type BaselineRead } from "../baseline.ts";
// Read inside functions only: `baseline-run.ts` imports the engine, which imports this module.
import { RECORDED_IDS } from "../baseline-run.ts";
import { codeCheckIds, type CodeChecks } from "./code-checks.ts";
import { identityOf, measured, showFinding, subjectKey, type CheckFinding } from "./findings.ts";
import type { Repo } from "./repo.ts";
import { CHECK_FAILED, type CheckRun } from "./run.ts";

/** One finding identity a check has on the base commit, with how many findings share it. */
export interface BaseFinding {
  /** Relative to the folder holding `.zita/`; empty for a finding with no file. */
  file: string;
  subjectHash: string;
  count: number;
  /** A measure's named thing and its value there. */
  measure?: { name: string; value: number } | undefined;
}

/** What one check finds on the base commit, or why it could not run there. */
export type AtBase = { kind: "ran"; findings: readonly BaseFinding[] } | { kind: "failed"; reason: string };

/** Runs checks on the base commit: per check asked for, what it finds there. */
export type BaseRunner = (checks: readonly string[]) => Promise<ReadonlyMap<string, AtBase>>;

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

/** What the baseline did with a run's findings. */
export type BaselineUse =
  /** No valid baseline: nothing was sorted, every finding counts as new. */
  | { kind: "none"; read: Exclude<BaselineRead, { kind: "valid" }> }
  | {
      kind: "sorted";
      /** One line per check with a sorted finding. */
      counts: readonly SortCount[];
      shown: readonly Shown[];
      /** The checks that could not run on the base commit: there, what the baseline does not hold counts as new. */
      baseRunFailed: readonly { check: string; reason: string }[];
    };

export interface SortInputs {
  read: BaselineRead;
  /** The fingerprint of a check's definition as it is now. */
  fingerprint(check: string): string;
  /** The change: the working tree and the base commit. */
  repo: Repo;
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

/**
 * The applied IDs a baseline records in this repo: zita's recorded checks,
 * and every ID a rule, a lint rule or the type check reports under. One of
 * them with no section in the baseline is not sorted, and never blocks.
 */
export function recordableIds(applied: ReadonlySet<string>, code: CodeChecks): string[] {
  const own = new Set(codeCheckIds(code));
  return [...applied].filter((id) => RECORDED_IDS.has(id) || own.has(id));
}

const strip = (text: string) => text.replaceAll(/\s+/gu, "");

/** What the sorter reads of the two trees. */
interface Trees {
  /** A file's text at the base commit; null when it is not there. */
  baseText(path: string): string | null;
  /** Whether a file, or a folder holding files, is at this path at the base commit, or in the working tree. */
  atBase(path: string): boolean;
  now(path: string): boolean;
  /** The numbers of the lines the change added to a file. */
  added(path: string): ReadonlySet<number>;
  /** The lines the change removed from a file, whitespace stripped. */
  removed(path: string): readonly string[];
}

function treesOf(repo: Repo): Trees {
  const changed = new Set(repo.changedFiles.map((file) => file.path));
  const now = new Set(repo.files);
  const base = new Set(repo.filesAtBase);
  const texts = new Map<string, string | null>();
  const folders = new Map<string, boolean>();
  const holds = (files: ReadonlySet<string>, side: string, path: string): boolean => {
    if (files.has(path)) return true;
    const key = `${side}\0${path}`;
    let known = folders.get(key);
    if (known === undefined) {
      known = [...files].some((file) => file.startsWith(`${path}/`));
      folders.set(key, known);
    }
    return known;
  };
  const added = new Map<string, Set<number>>();
  for (const line of repo.addedLines) added.set(line.path, (added.get(line.path) ?? new Set()).add(line.line));
  const removed = new Map<string, string[]>();
  for (const line of repo.removedLines) removed.set(line.path, [...(removed.get(line.path) ?? []), strip(line.text)]);
  return {
    baseText(path) {
      if (!texts.has(path)) {
        // A file the change did not touch is at the base commit as it is now: no need to ask git for it.
        const same = now.has(path) && base.has(path) && !changed.has(path);
        texts.set(path, same ? (repo.read(path) ?? repo.readAtBase(path)) : repo.readAtBase(path));
      }
      return texts.get(path) ?? null;
    },
    atBase: (path) => holds(base, "base", path),
    now: (path) => holds(now, "now", path),
    added: (path) => added.get(path) ?? new Set(),
    removed: (path) => removed.get(path) ?? [],
  };
}

/** Whether a finding can be on the base commit, as far as the base files tell. */
type Presence = "there" | "gone" | "unknown";

/** Flagged code: there when the file at the base commit still holds it, whitespace aside. */
function codePresence(finding: CheckFinding, text: string, trees: Trees): Presence {
  if (finding.file === undefined) return "unknown";
  const base = trees.baseText(finding.file);
  return base !== null && strip(base).includes(strip(text)) ? "there" : "gone";
}

/**
 * A whole-repo finding: gone when its file, or a file or folder it names, is
 * in the working tree and not at the base commit. There when they all are,
 * and each name the file's text holds now is in its text there too. A name
 * that is new in the text may be the tool's own word, so that case is unknown.
 */
function namedPresence(finding: CheckFinding, names: readonly string[], repo: Repo, trees: Trees): Presence {
  const paths = [...(finding.file === undefined ? [] : [finding.file]), ...names].filter((path) => trees.now(path));
  if (paths.some((path) => !trees.atBase(path))) return "gone";
  if (finding.file === undefined) return "there";
  const now = repo.read(finding.file);
  const base = trees.baseText(finding.file);
  if (now === null || base === null) return "there";
  return names.every((name) => !now.includes(name) || base.includes(name)) ? "there" : "unknown";
}

type Place = "old" | "new" | "drift";

/** A group of findings that waits for the run on the base commit. */
interface Pending {
  check: string;
  settle(atBase: AtBase): void;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

/** Sorts one check's findings against its section. Groups the base files cannot settle are returned as pending. */
function sortCheck(
  check: string,
  findings: readonly CheckFinding[],
  entries: readonly BaselineEntry[],
  repo: Repo,
  trees: Trees,
  place: (finding: CheckFinding, as: Place) => void,
): Pending[] {
  const byKey = new Map(entries.map((entry) => [entryKey(entry), entry]));
  const pending: Pending[] = [];

  // Flagged code and whole-repo findings: one group per identity, sorted by count.
  const counted = findings.filter((finding) => finding.subject.kind !== "measure");
  for (const [key, group] of groupBy(counted, (finding) => entryKey(identityOf(finding)))) {
    const [first] = group;
    if (first === undefined) continue;
    const entry = byKey.get(key);
    const count = entry?.count ?? 0;
    // A person added it, with a reason: it holds whatever the base commit has.
    const vouched = entry?.reason !== undefined;
    const subject = first.subject;
    // Findings on lines the change added, beyond the lines it removed with the same code, were written by the change.
    let rest = group;
    let written: CheckFinding[] = [];
    if (subject.kind === "code" && first.file !== undefined) {
      const added = trees.added(first.file);
      const code = strip(subject.text);
      const onAdded = group.filter((finding) => finding.line !== undefined && added.has(finding.line));
      const moved = Math.min(onAdded.length, trees.removed(first.file).filter((line) => line.includes(code)).length);
      written = onAdded.slice(moved);
      rest = group.filter((finding) => !written.includes(finding));
    }
    /** `there`: how many findings of this identity the check has on the base commit. */
    const settle = (there: number) => {
      const old = vouched ? Math.min(rest.length, count) : Math.min(rest.length, count, there);
      const drift = Math.max(0, Math.min(rest.length, there) - old);
      rest.forEach((finding, index) => place(finding, index < old ? "old" : index < old + drift ? "drift" : "new"));
      const covered = vouched ? Math.min(written.length, count - old) : 0;
      written.forEach((finding, index) => place(finding, index < covered ? "old" : "new"));
    };
    const presence = subject.kind === "code" ? codePresence(first, subject.text, trees) : subject.kind === "named" ? namedPresence(first, subject.names, repo, trees) : "unknown";
    if (rest.length === 0 || presence === "gone") settle(0);
    // The entry covers them all, and the base files say it still holds.
    else if (rest.length <= count && (vouched || presence === "there")) settle(rest.length);
    else
      pending.push({
        check,
        settle: (atBase) =>
          // With no run there, what the baseline holds stays old and the rest is new.
          settle(atBase.kind === "failed" ? Math.min(rest.length, count) : atBase.findings.filter((found) => entryKey(found) === key).reduce((sum, found) => sum + found.count, 0)),
      });
  }

  // Measures: one group per named thing, each value compared with its value on the base commit.
  const left = new Map(entries.map((entry) => [entryKey(entry), entry.count]));
  const take = (key: string): boolean => {
    const count = left.get(key) ?? 0;
    if (count > 0) left.set(key, count - 1);
    return count > 0;
  };
  const measures = findings.flatMap((finding) => (finding.subject.kind === "measure" ? [{ finding, name: finding.subject.name, value: finding.subject.value }] : []));
  for (const group of groupBy(measures, ({ finding, name }) => JSON.stringify([finding.file ?? "", name])).values()) {
    const [first] = group;
    if (first === undefined) continue;
    const file = first.finding.file ?? "";
    const keyAt = (value: number) => entryKey({ file, subjectHash: subjectKey(measured(first.name, value)) });
    const waiting = group.filter(({ finding, value }) => {
      const vouched = byKey.get(keyAt(value))?.reason !== undefined && take(keyAt(value));
      if (vouched) place(finding, "old");
      return !vouched;
    });
    if (waiting.length === 0) continue;
    // A file that is not at the base commit has no value there.
    if (first.finding.file !== undefined && trees.now(first.finding.file) && !trees.atBase(first.finding.file)) {
      for (const { finding } of waiting) place(finding, "new");
      continue;
    }
    pending.push({
      check,
      settle(atBase) {
        if (atBase.kind === "failed") {
          for (const { finding, value } of waiting) place(finding, take(keyAt(value)) ? "old" : "new");
          return;
        }
        const there = atBase.findings
          .flatMap(({ file: at, measure, count }) => (at === file && measure?.name === first.name ? Array.from({ length: count }, () => measure.value) : []))
          .toSorted((left, right) => right - left);
        // Two things of one name in one file are paired worst with worst.
        waiting
          .toSorted((left, right) => right.value - left.value)
          .forEach(({ finding, value }, index) => {
            const before = there[index];
            // Every measure a baseline records is worse when higher. Worse than at the base commit, or not flagged there: the change made it.
            if (before === undefined || value > before) place(finding, "new");
            else place(finding, take(keyAt(value)) || take(keyAt(before)) ? "old" : "drift");
          });
      },
    });
  }
  return pending;
}

/**
 * Sorts the run's findings by the baseline. Old findings leave the run; drift
 * and the findings of a stale or unrecorded check leave it too and are kept
 * to be shown; new findings, and those a baseline never records, stay as they
 * are. `atBase` is asked once, for the checks the base files cannot settle.
 */
export async function sortByBaseline(run: CheckRun, { read, fingerprint, repo, atBase }: SortInputs): Promise<CheckRun> {
  if (read.kind !== "valid") return { ...run, baseline: { kind: "none", read } };
  const placed = new Map<CheckFinding, Place | ShownWhy>();
  const trees = treesOf(repo);
  const pending: Pending[] = [];
  for (const [check, findings] of groupBy(run.findings.filter(isRecorded), (finding) => finding.check)) {
    const section = read.baseline.checks[check];
    if (section === undefined) for (const finding of findings) placed.set(finding, "not-recorded");
    else if (section.fingerprint !== fingerprint(check)) for (const finding of findings) placed.set(finding, "stale");
    else pending.push(...sortCheck(check, findings, section.entries, repo, trees, (finding, as) => placed.set(finding, as)));
  }
  const asked = [...new Set(pending.map((group) => group.check))];
  const there = asked.length === 0 ? new Map<string, AtBase>() : await atBase(asked);
  const result = (check: string): AtBase => there.get(check) ?? { kind: "failed", reason: "it did not run there" };
  for (const group of pending) group.settle(result(group.check));

  const counts = new Map<string, SortCount>();
  const shown: Shown[] = [];
  for (const finding of run.findings) {
    const as = placed.get(finding);
    if (as === undefined) continue;
    if (as === "old" || as === "new" || as === "drift") {
      const count = counts.get(finding.check) ?? { check: finding.check, old: 0, new: 0, drift: 0 };
      count[as] += 1;
      counts.set(finding.check, count);
    }
    if (as !== "old" && as !== "new") shown.push({ finding: { ...finding, blocking: false }, why: as });
  }
  return {
    ...run,
    findings: run.findings.filter((finding) => (placed.get(finding) ?? "new") === "new"),
    baseline: {
      kind: "sorted",
      counts: [...counts.values()].toSorted((left, right) => compareCheckIds(left.check, right.check)),
      shown,
      baseRunFailed: asked.flatMap((check) => {
        const ran = result(check);
        return ran.kind === "failed" ? [{ check, reason: ran.reason }] : [];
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
 * What a person is told of the findings the baseline kept out of the run,
 * one block per case: drift, stale checks, checks with no section, and checks
 * that could not run on the base commit. Old findings are not listed.
 */
export function describeSorted(use: BaselineUse | undefined): string[] {
  if (use?.kind !== "sorted") return [];
  const of = (why: ShownWhy) => use.shown.filter((shown) => shown.why === why).map((shown) => shown.finding);
  const [drift, stale, unrecorded] = [of("drift"), of("stale"), of("not-recorded")];
  return [
    ...(drift.length > 0
      ? [
          [
            `zita: drift, never blocking (${plural(drift.length, "finding")}). They reached the default branch after the baseline was recorded. Fix one, or record it with \`zita baseline --add <id> --reason <text>\`:`,
            ...listed(drift),
          ].join("\n"),
        ]
      : []),
    ...(stale.length > 0
      ? [
          [
            `zita: stale in the baseline, never blocking (${plural(stale.length, "finding")}: ${idsOf(stale)}). The check's definition changed since it was recorded. \`zita baseline --check <ID>\` records it again:`,
            ...listed(stale),
          ].join("\n"),
        ]
      : []),
    ...(unrecorded.length > 0
      ? [
          [
            `zita: not recorded in the baseline, never blocking (${plural(unrecorded.length, "finding")}: ${idsOf(unrecorded)}). The baseline has no section for the check. \`zita baseline --check <ID>\` records it:`,
            ...listed(unrecorded),
          ].join("\n"),
        ]
      : []),
    ...(use.baseRunFailed.length > 0
      ? [
          [
            `zita: ${plural(use.baseRunFailed.length, "check")} could not run on the base commit, so drift cannot be told from new there: what the baseline does not hold counts as new. \`zita baseline --add <id> --reason <text>\` records one finding:`,
            ...use.baseRunFailed.map((failed) => `- ${failed.check}: ${failed.reason}`),
          ].join("\n"),
        ]
      : []),
  ];
}

/** Why every finding counts as new, said beside the findings that block: there is no valid baseline. Null when there is one. */
export function describeNoBaseline(use: BaselineUse | undefined): string | null {
  if (use?.kind !== "none") return null;
  const { read } = use;
  const why = read.kind === "missing" ? `there is no ${read.file}` : read.kind === "invalid" ? `${read.file} is invalid (${read.problem})` : `${read.file} has merge conflict markers`;
  const fix = read.kind === "conflicted" ? "`zita baseline --shrink` settles it." : "`zita baseline` records what is already wrong.";
  return `No baseline: ${why}, so every finding counts as new. ${fix}`;
}

/** What the findings log keeps of the baseline's part in a run. */
export function loggedBaseline(use: BaselineUse): Record<string, unknown> {
  if (use.kind === "none") return { state: use.read.kind };
  const checksOf = (why: ShownWhy) => [...new Set(use.shown.filter((shown) => shown.why === why).map((shown) => shown.finding.check))].toSorted(compareCheckIds);
  return { state: "used", counts: use.counts, stale: checksOf("stale"), notRecorded: checksOf("not-recorded"), baseRunFailed: use.baseRunFailed };
}
