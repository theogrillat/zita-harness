/**
 * `.zita/baseline.json`: what was already wrong when a repo adopted zita
 * (ADR decision 19).
 *
 * A person writes it with `zita baseline`; nothing writes it during normal
 * work. Per check ID it holds the commit it was recorded at, a fingerprint of
 * the check's definition, and one entry per finding identity (check, file,
 * subject hash) with a count. An entry a person added later carries its
 * reason.
 *
 * The file is sorted, grouped by check, one entry per line, so a merge
 * conflicts on whole entries. A file with conflict markers is read side by
 * side; `zita baseline --shrink` settles it, keeping the entries both sides
 * have. Any other file that does not match the schema counts as no baseline.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { z } from "zod";
import { findCheck, isCheckId } from "./checks.ts";
import type { CodeSettings } from "./config.ts";
import type { LintRule } from "./lint.ts";
import type { RoleMap } from "./roles.ts";
import type { Rule } from "./rules.ts";
import { THRESHOLDS, type Thresholds } from "./thresholds.ts";
import { findingId } from "./turn-end/findings.ts";

/** The baseline's file name inside a repo's `.zita/`. */
export const BASELINE_FILE = "baseline.json";

const HASH = /^[0-9a-f]{16}$/;

/** What makes two entries of one check the same finding: its file and its subject's hash. */
export const entryKey = (entry: { file: string; subjectHash: string }) => JSON.stringify([entry.file, entry.subjectHash]);

/** An entry's file as a person reads it; a finding with no file has an empty one. */
export const fileLabel = (file: string) => (file === "" ? "(no file)" : file);

export const plural = (count: number, word: string) => `${String(count)} ${word}${count === 1 ? "" : "s"}`;

const EntrySchema = z.strictObject({
  /** Relative to the folder holding `.zita/`; empty for a finding with no file. */
  file: z.string(),
  /** The hash of the finding's subject (`subjectKey`). */
  subjectHash: z.string().regex(HASH, { message: "must be a subject hash, 16 hexadecimal digits" }),
  /** How many findings of the check share this identity. */
  count: z.number().int().min(1),
  /** Why a person added it after the check was recorded. */
  reason: z.string().trim().min(1).optional(),
  /** The flagged code, or the finding's message: shown to a person, not matched on. */
  text: z.string(),
});
export type BaselineEntry = z.infer<typeof EntrySchema>;

const SectionSchema = z.strictObject({
  /** The commit the check was recorded at; null in a repo with no commit yet. */
  commit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/, { message: "must be a commit hash" })
    .nullable(),
  /** The fingerprint of the check's definition when it was recorded (`fingerprintOf`). */
  fingerprint: z.string().regex(HASH, { message: "must be a fingerprint, 16 hexadecimal digits" }),
  entries: z.array(EntrySchema),
});
export type BaselineSection = z.infer<typeof SectionSchema>;

const FileSchema = z
  .strictObject({
    version: z.literal(1),
    checks: z.record(z.string(), SectionSchema),
  })
  .superRefine((file, context) => {
    for (const [check, section] of Object.entries(file.checks)) {
      if (!isCheckId(check)) context.addIssue({ code: "custom", path: ["checks", check], message: `${check} is not a zita check ID` });
      const seen = new Set<string>();
      for (const entry of section.entries) {
        const key = entryKey(entry);
        if (seen.has(key)) context.addIssue({ code: "custom", path: ["checks", check], message: `two entries for ${entry.file || "(no file)"} ${entry.subjectHash}` });
        seen.add(key);
      }
    }
  });
/** The baseline: one section per recorded check ID. */
export type Baseline = z.infer<typeof FileSchema>;

/** What `.zita/baseline.json` holds. Only `valid` is a baseline; the others count as none. */
export type BaselineRead =
  | { kind: "missing"; file: string }
  | { kind: "invalid"; file: string; problem: string }
  /** Merge conflict markers, each side a valid baseline: `--shrink` settles it. */
  | { kind: "conflicted"; file: string; sides: readonly [Baseline, Baseline] }
  | { kind: "valid"; file: string; baseline: Baseline };

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = [...issue.path, ...(issue.code === "unrecognized_keys" ? [issue.keys.join(", ")] : [])];
      return path.length > 0 ? `${path.join(".")}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

/** Reads one text as a baseline, or says why it is not one. */
function parse(text: string): { baseline: Baseline } | { problem: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { problem: `not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const parsed = FileSchema.safeParse(data);
  return parsed.success ? { baseline: parsed.data } : { problem: describeIssues(parsed.error) };
}

const OURS = /^<{7}(?: |$)/;
const BASE = /^\|{7}(?: |$)/;
const THEIRS = /^={7}$/;
const END = /^>{7}(?: |$)/;

/** Both sides of a text with merge conflict markers (a diff3 base part is dropped), or null when it has none. */
export function conflictSides(text: string): readonly [string, string] | null {
  const ours: string[] = [];
  const theirs: string[] = [];
  let part: "both" | "ours" | "base" | "theirs" = "both";
  let conflicted = false;
  for (const line of text.split("\n")) {
    if (part === "both" && OURS.test(line)) {
      part = "ours";
      conflicted = true;
    } else if (part === "ours" && BASE.test(line)) part = "base";
    else if ((part === "ours" || part === "base") && THEIRS.test(line)) part = "theirs";
    else if (part === "theirs" && END.test(line)) part = "both";
    else {
      if (part === "both" || part === "ours") ours.push(line);
      if (part === "both" || part === "theirs") theirs.push(line);
    }
  }
  return conflicted && part === "both" ? [ours.join("\n"), theirs.join("\n")] : null;
}

/** Reads one text as a baseline, as a commit held it: one with merge conflict markers is not one. */
export function parseBaselineText(text: string): { baseline: Baseline } | { problem: string } {
  return conflictSides(text) === null ? parse(text) : { problem: "merge conflict markers" };
}

/** Reads `<zitaDir>/baseline.json`. Never throws. */
export async function readBaseline(zitaDir: string): Promise<BaselineRead> {
  const file = join(zitaDir, BASELINE_FILE);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : String(error);
    return code === "ENOENT" ? { kind: "missing", file } : { kind: "invalid", file, problem: `cannot be read (${code})` };
  }
  const sides = conflictSides(text);
  if (sides === null) {
    const read = parse(text);
    return "problem" in read ? { kind: "invalid", file, problem: read.problem } : { kind: "valid", file, baseline: read.baseline };
  }
  const [ours, theirs] = [parse(sides[0]), parse(sides[1])];
  if ("problem" in ours) return { kind: "invalid", file, problem: `merge conflict markers, and our side is not a baseline: ${ours.problem}` };
  if ("problem" in theirs) return { kind: "invalid", file, problem: `merge conflict markers, and their side is not a baseline: ${theirs.problem}` };
  return { kind: "conflicted", file, sides: [ours.baseline, theirs.baseline] };
}

/** The one warning at session start when the file is there but counts as no baseline, or null. */
export function baselineWarning(read: BaselineRead): string | null {
  switch (read.kind) {
    case "missing":
    case "valid":
      return null;
    case "invalid":
      return `zita: ${read.file} is invalid: ${read.problem}. It counts as no baseline. \`zita baseline\` records it again.`;
    case "conflicted":
      return `zita: ${read.file} has merge conflict markers. It counts as no baseline until \`zita baseline --shrink\` settles it, keeping the entries both sides have.`;
  }
}

/** The entry of `section` with the same identity as `entry`, or undefined. */
export function entryOf(section: BaselineSection, entry: Pick<BaselineEntry, "file" | "subjectHash">): BaselineEntry | undefined {
  const key = entryKey(entry);
  return section.entries.find((known) => entryKey(known) === key);
}

/**
 * A section's entries by identity (`entryKey`), for a caller that looks up
 * many: one lookup per finding through `entryOf` goes through every entry,
 * which on a whole repo's findings is quadratic.
 */
export function entriesByKey(section: BaselineSection): Map<string, BaselineEntry> {
  return new Map(section.entries.map((entry) => [entryKey(entry), entry]));
}

/**
 * The entries both sides have, each at the lower count, with the reason
 * either side gave. A check's commit and fingerprint come from the side whose
 * fingerprint is `current`'s for it, else from our side. A check only one
 * side recorded is left out: both sides must have an entry for it to stay.
 */
export function bothSidesHave(ours: Baseline, theirs: Baseline, current: ReadonlyMap<string, string> = new Map()): Baseline {
  const checks: Record<string, BaselineSection> = {};
  for (const [check, mine] of Object.entries(ours.checks)) {
    const other = theirs.checks[check];
    if (other === undefined) continue;
    const meta = other.fingerprint === current.get(check) && mine.fingerprint !== current.get(check) ? other : mine;
    const theirEntries = entriesByKey(other);
    checks[check] = {
      commit: meta.commit,
      fingerprint: meta.fingerprint,
      entries: mine.entries.flatMap((entry) => {
        const match = theirEntries.get(entryKey(entry));
        if (match === undefined) return [];
        const reason = entry.reason ?? match.reason;
        return [{ ...entry, count: Math.min(entry.count, match.count), ...(reason === undefined ? {} : { reason }) }];
      }),
    };
  }
  return { version: 1, checks };
}

/** Strings by code point: the same order on every machine, whatever its locale. */
export const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** Check IDs in a stable order: by prefix, then by number. */
export function compareCheckIds(left: string, right: string): number {
  const [leftPrefix = "", leftNumber = "0"] = left.split("-");
  const [rightPrefix = "", rightNumber = "0"] = right.split("-");
  return compareText(leftPrefix, rightPrefix) || Number(leftNumber) - Number(rightNumber);
}

const compareEntries = (left: BaselineEntry, right: BaselineEntry) => compareText(left.file, right.file) || compareText(left.subjectHash, right.subjectHash);

/** The file's text: checks sorted, each with its commit and fingerprint, then its entries sorted, one per line. */
export function formatBaseline(baseline: Baseline): string {
  const checks = Object.entries(baseline.checks).toSorted(([left], [right]) => compareCheckIds(left, right));
  const sections = checks.map(([check, section]) => {
    const entries = section.entries.toSorted(compareEntries).map((entry) => {
      // One key order, so an entry's line only changes when the entry does.
      const { file, subjectHash, count, reason, text } = entry;
      return `        ${JSON.stringify({ file, subjectHash, count, ...(reason === undefined ? {} : { reason }), text })}`;
    });
    return [
      `    ${JSON.stringify(check)}: {`,
      `      "commit": ${JSON.stringify(section.commit)},`,
      `      "fingerprint": ${JSON.stringify(section.fingerprint)},`,
      entries.length === 0 ? `      "entries": []` : `      "entries": [\n${entries.join(",\n")}\n      ]`,
      "    }",
    ].join("\n");
  });
  return `{\n  "version": 1,\n  "checks": {${sections.length === 0 ? "" : `\n${sections.join(",\n")}\n  `}}\n}\n`;
}

/** Writes the baseline in one step, through a temporary file renamed over it. */
export async function writeBaseline(zitaDir: string, baseline: Baseline): Promise<string> {
  const file = join(zitaDir, BASELINE_FILE);
  const temporary = join(zitaDir, `${BASELINE_FILE}.${String(process.pid)}.${randomUUID()}`);
  await writeFile(temporary, formatBaseline(baseline));
  await rename(temporary, file);
  return file;
}

/**
 * zita's version of each check whose findings changed since it was first
 * shipped: bump it when a check starts to find, or to name, things
 * differently, so a recorded check turns stale. A check not listed is at 1.
 */
const CHECK_VERSIONS: Readonly<Record<string, number>> = {};

/** The version of the linter zita brings, which lint findings depend on. */
const LINT_ENGINE_VERSION = z.object({ version: z.string() }).parse(createRequire(import.meta.url)("@biomejs/wasm-nodejs/package.json")).version;

/** What a check's findings depend on besides the code: what its fingerprint is made of. */
export interface Definitions {
  roles: RoleMap;
  rules: readonly Rule[];
  lint: readonly LintRule[];
  thresholds: Thresholds;
  /** The repo's library names, which the code scans read. */
  settings: CodeSettings;
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

/**
 * A fingerprint of a check's definition: zita's version of the check, the
 * repo's rules and lint rules on its ID with their options (and the version
 * of the linter zita brings when it has rules of it), the thresholds it reads
 * (not the time limits on the repo's commands) and the role map. A
 * recorded check whose fingerprint changed is stale. The repo's library
 * names, which change what the code scans find, count for every check.
 */
export function fingerprintOf(check: string, { roles, rules, lint, thresholds, settings }: Definitions): string {
  const ownLint = lint.filter((rule) => rule.check.id === check).toSorted((left, right) => compareText(left.name, right.name));
  return hash({
    check,
    version: CHECK_VERSIONS[check] ?? 1,
    rules: rules
      .filter((rule) => rule.check.id === check)
      .toSorted((left, right) => compareText(left.id, right.id))
      .map((rule) => [rule.id, rule.language, rule.roles, rule.exceptRoles, rule.exceptPaths, rule.matcher]),
    lint: ownLint.map((rule) => [rule.linter, rule.name, rule.roles, rule.exceptRoles, rule.options ?? null]),
    // The linter zita brings is part of the definition; the repo's own linter is the repo's tool, as its tests are.
    linter: ownLint.some((rule) => rule.linter === "biome") ? LINT_ENGINE_VERSION : null,
    // A time limit says whether a command ran, not what a check finds: raising one leaves the check's entries as they are.
    // (The linter's limit, the one read by `lint` rather than by IDs, is a time limit too.)
    thresholds: THRESHOLDS.filter((threshold) => threshold.kind !== "seconds" && threshold.checks !== "lint" && threshold.checks.includes(check)).map((threshold) => [threshold.name, thresholds[threshold.name]]),
    roles: hash([roles.projects, roles.unread]),
    settings,
  });
}

/**
 * The IDs of `recordable` (the applied IDs a baseline records) whose section
 * was recorded under another definition than `current` gives today, in order.
 * Their findings never block until a person records them again. None when the
 * file counts as no baseline.
 */
export function staleChecks(read: BaselineRead, current: (check: string) => string, recordable: readonly string[]): string[] {
  if (read.kind !== "valid") return [];
  return recordable
    .filter((check) => {
      const section = read.baseline.checks[check];
      return section !== undefined && section.fingerprint !== current(check);
    })
    .toSorted(compareCheckIds);
}

/** The words that refer back to one thing or to several. */
export const referTo = (count: number) =>
  count === 1 ? { its: "its", it: "it", itWas: "it was", blocks: "blocks" } : { its: "their", it: "them", itWas: "they were", blocks: "block" };

/** "1 check is" or "N checks are" stale in the baseline. */
const staleCount = (count: number) => `${plural(count, "check")} ${count === 1 ? "is" : "are"} stale in the baseline`;

/** The warning at session start when applied checks are stale, or null when none is. */
export function staleWarning(stale: readonly string[]): string | null {
  if (stale.length === 0) return null;
  const { its, it, itWas } = referTo(stale.length);
  return `zita: ${staleCount(stale.length)}: run \`zita baseline\`. The definition changed since ${itWas} recorded, so ${its} findings never block until then. \`/zita status\` lists ${it}.`;
}

/** The status line while applied checks are stale, or undefined to clear it. */
export function staleStatus(stale: readonly string[]): string | undefined {
  return stale.length === 0 ? undefined : `zita: ${staleCount(stale.length)}: run \`zita baseline\``;
}

/** How many findings a section holds: each entry's count. */
export function findingCount(section: BaselineSection): number {
  return section.entries.reduce((sum, entry) => sum + entry.count, 0);
}

/** A check's line in a list: its ID and name. */
const namedLine = (check: string) => `- ${check} ${findCheck(check)?.name ?? ""}`.trimEnd();

/**
 * The lines `/zita status` shows for the baseline: per recorded check, its
 * count and whether it is stale; the entries a person added, with their
 * reasons; the checks whose count reached zero. It says what each case does
 * at the gates: with no baseline every finding counts as new, and a stale
 * check, or one of `recordable` (the applied IDs a baseline records) with no
 * section, never blocks until it is recorded.
 */
export function describeBaseline(read: BaselineRead, current: (check: string) => string, recordable: readonly string[] = []): string[] {
  const NONE = "Until then every finding counts as new at the gates.";
  switch (read.kind) {
    case "missing":
      return [`Baseline: none. \`zita baseline\` records what is wrong today, in ${read.file}. ${NONE}`];
    case "invalid":
      return [`Baseline: ${read.file} is invalid: ${read.problem}. It counts as no baseline. \`zita baseline\` records it again. ${NONE}`];
    case "conflicted":
      return [`Baseline: ${read.file} has merge conflict markers. It counts as no baseline until \`zita baseline --shrink\` settles it. ${NONE}`];
    case "valid":
      break;
  }
  const checks = Object.entries(read.baseline.checks).toSorted(([left], [right]) => compareCheckIds(left, right));
  const unrecorded = recordable.filter((check) => read.baseline.checks[check] === undefined).toSorted(compareCheckIds);
  const notRecorded =
    unrecorded.length === 0
      ? []
      : [
          `Not recorded (${plural(unrecorded.length, "applied check")}): their findings are shown and never block until \`zita baseline --check <ID>\` records them:`,
          ...unrecorded.map(namedLine),
        ];
  if (checks.length === 0) return [`Baseline in ${read.file}: no check recorded.`, ...notRecorded];
  const stale = staleChecks(read, current, recordable);
  const { its, it, itWas } = referTo(stale.length);
  const staleList =
    stale.length === 0
      ? []
      : [
          `Stale (${plural(stale.length, "applied check")}): the definition changed since ${itWas} recorded, so ${its} findings never block until \`zita baseline\` records ${it} again:`,
          ...stale.map(namedLine),
        ];
  const lines = [
    `Baseline in ${read.file} (${plural(checks.length, "check")}). At the gates a finding it holds stays quiet, one the change made is flagged, and one that reached the default branch since (drift) is shown and never blocks:`,
  ];
  for (const [check, section] of checks) {
    const name = findCheck(check)?.name ?? "";
    const count = findingCount(section);
    const stale = section.fingerprint === current(check) ? "" : `; stale: its definition changed since it was recorded, \`zita baseline --check ${check}\` records it again; until then its findings never block`;
    const zero = count === 0 ? "; nothing left: it can be made blocking" : "";
    lines.push(`- ${check} ${name}: ${plural(count, "finding")} in ${plural(new Set(section.entries.map((entry) => entry.file)).size, "file")}${zero}${stale}`);
    for (const { file, subjectHash, reason } of section.entries)
      if (reason !== undefined) lines.push(`    added ${findingId({ check, file, subjectHash })} (${fileLabel(file)}): “${reason}”`);
  }
  return [...lines, ...staleList, ...notRecorded];
}
