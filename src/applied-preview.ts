/**
 * One skill's applied part, beside the evidence: shown while the
 * `align-harness` skill drafts it, before anything is written.
 *
 * The applied part of a skill is everything the repo writes for it: the
 * applied text (`skills/<name>.md`), the rules and lint rules that name the
 * skill's check IDs, the notes of the reviewers that cover them, and those
 * IDs' statuses. The preview reads them from a folder shaped like `.zita/`
 * (a copy holding a proposal, or `.zita/` itself), and the role map from the
 * repo's own `.zita/`. For each rule it runs the fixtures, and for each rule
 * and lint rule it shows where the repo's code is flagged today: where the
 * repo goes against the paradigm. That never holds a status back: an applied
 * ID shows how many of those places go into the baseline.
 *
 * `zita applied <skill> [dir]` prints it.
 */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { canRun, describeEvidence, type Evidence } from "./check-evidence.ts";
import { CHECKS, type CheckDefinition } from "./checks.ts";
import { lintKey, LintEngine, lintOff, matchingLint, type LintRule, type LintSet, type Ruff } from "./lint.ts";
import { disagreement } from "./manifest-preview.ts";
import { describeFlag, isNotDecided, type CheckRow, type Manifest } from "./manifest.ts";
import { roleNotMapped, type ReviewerConfig } from "./reviews/reviewers.ts";
import type { RoleMap } from "./roles.ts";
import { describeRefusal, findMatches, matchingRules, ruleRoleNotMapped, testRule, type FixtureFailure, type Rule, type RuleSet } from "./rules.ts";
import { paradigmFile, type Applied, type SkillDefinition } from "./skills.ts";

/** At most this many places shown per rule or lint rule; the rest are counted. */
export const MAX_EXAMPLES = 3;
/** A file larger than this is not read for the places a rule flags. */
const MAX_FILE_BYTES = 1024 * 1024;

/** One place in the repo's code a rule or lint rule flags. */
export interface Place {
  /** Relative to the role map's base. */
  file: string;
  line: number;
  quote: string;
}

/** Where the repo's code is flagged by one rule or lint rule today. */
export interface Flagged {
  places: number;
  files: number;
  /** The first places, at most `MAX_EXAMPLES`. */
  examples: Place[];
}

/** Where the repo's code is flagged today, per rule id and per lint rule name. Lint holds why it could not run, when it could not. */
export interface RepoFlags {
  rules: ReadonlyMap<string, Flagged>;
  lint: ReadonlyMap<string, Flagged> | { error: string };
}

/** Everything the preview of one skill's applied part reads. */
export interface AppliedSources {
  skill: SkillDefinition;
  /** The folder the applied part is read from: a copy of `.zita/` holding a proposal, or `.zita/` itself. */
  dir: string;
  /** The repo's role map, always from its own `.zita/`. */
  roles: RoleMap;
  applied: Applied;
  manifest: Manifest;
  /** The reviewers with the folder's notes, or why `reviewers.json` is invalid. */
  reviewers: readonly ReviewerConfig[] | { problem: string };
  rules: RuleSet;
  lint: LintSet;
  /** The evidence for every check ID, read with the folder's reviewers, rules and lint. */
  evidence: readonly Evidence[];
  flags: RepoFlags;
}

/** The preview, and whether anything in the folder would be refused, fail or be flagged. */
export interface AppliedPreview {
  lines: string[];
  /** True when a file is invalid, a rule is refused or fails its fixtures, a lint rule is refused, or `/zita status` would flag the manifest. */
  flagged: boolean;
}

const plural = (count: number, one: string, many = `${one}s`) => `${String(count)} ${count === 1 ? one : many}`;

/** The check IDs that belong to `skill`, in zita's order. */
export function skillChecks(skill: SkillDefinition): CheckDefinition[] {
  return CHECKS.filter((check) => check.skill === skill.name);
}

function collect(places: readonly Place[]): Flagged {
  return { places: places.length, files: new Set(places.map((place) => place.file)).size, examples: places.slice(0, MAX_EXAMPLES) };
}

/** The text of each file in `files`, relative to `base`; `null` for one that cannot be read or is too large. */
async function readSource(base: string, file: string): Promise<string | null> {
  try {
    const path = join(base, file);
    if ((await stat(path)).size > MAX_FILE_BYTES) return null;
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * Where each of `rules` flags the repo's code today: every file that plays
 * one of the rule's roles and none of its `exceptRoles`, whatever the ID's
 * status, as it would run once applied.
 */
export async function flagRules(rules: readonly Rule[], roles: RoleMap, files: readonly string[]): Promise<Map<string, Flagged>> {
  const all = new Set(rules.map((rule) => rule.check.id));
  const found = new Map<string, Place[]>(rules.map((rule) => [rule.id, []]));
  for (const file of files) {
    const running = matchingRules(file, rules, roles, all);
    if (running.length === 0) continue;
    const source = await readSource(roles.base, file);
    if (source === null) continue;
    for (const rule of running) for (const match of findMatches(rule, file, source)) found.get(rule.id)!.push({ file, ...match });
  }
  return new Map([...found].map(([id, places]) => [id, collect(places)]));
}

/**
 * Where each of `rules` flags the repo's code today, through the same linter
 * and mapping as at each edit, on every file the mapping reads, whatever the
 * ID's status. Lint that cannot run gives its error. ruff's rules run on
 * `ruff`, and flag nothing without it.
 */
export async function flagLint(rules: readonly LintRule[], roles: RoleMap, files: readonly string[], ruff: Ruff | null): Promise<RepoFlags["lint"]> {
  const found = new Map<string, Place[]>(rules.map((rule) => [rule.name, []]));
  const all = new Set(rules.map((rule) => rule.check.id));
  const linted = files.map((file) => ({ file, rules: matchingLint(file, rules, roles, all) })).filter((entry) => entry.rules.length > 0);
  if (linted.length > 0) {
    const engine = new LintEngine(roles.base, rules, ruff, null, "once");
    try {
      for (const { file, rules: running } of linted) {
        const source = await readSource(roles.base, file);
        if (source === null) continue;
        const diagnostics = await engine.lint(join(roles.base, file), source);
        for (const rule of running)
          for (const hit of diagnostics.filter((diagnostic) => diagnostic.rule === lintKey(rule)))
            found.get(rule.name)!.push({ file, line: hit.line, quote: hit.quote });
      }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    } finally {
      await engine.dispose();
    }
  }
  return new Map([...found].map(([name, places]) => [name, collect(places)]));
}

function indent(code: string, by: string): string {
  return code
    .trimEnd()
    .split("\n")
    .map((line) => `${by}${line}`)
    .join("\n");
}

function describeFixture(failure: FixtureFailure): string {
  const what = failure.kind === "invalid" ? `invalid example ${String(failure.index)} is not flagged` : `valid example ${String(failure.index)} is flagged`;
  return `      ${what}:\n${indent(failure.code, "        ")}`;
}

function flaggedLines(flagged: Flagged | undefined, by: string): string[] {
  if (flagged === undefined) return [];
  if (flagged.places === 0) return [`${by}in the repo today: flags nothing`];
  const lines = [`${by}in the repo today: flags ${plural(flagged.places, "place")} in ${plural(flagged.files, "file")}`];
  for (const place of flagged.examples) lines.push(`${by}  ${place.file}:${String(place.line)} \`${place.quote}\``);
  if (flagged.places > flagged.examples.length) lines.push(`${by}  and ${plural(flagged.places - flagged.examples.length, "more place")}`);
  return lines;
}

const scope = (roles: readonly string[] | null, exceptRoles: readonly string[] | undefined) =>
  `roles: ${roles === null ? "any role" : roles.join(", ")}${exceptRoles === undefined || exceptRoles.length === 0 ? "" : `; except: ${exceptRoles.join(", ")}`}`;

function statusText(row: CheckRow): string {
  if (row.status === null) return "UNDECIDED (no status)";
  if (isNotDecided(row)) return "pending, not decided yet";
  return row.status;
}

function appliedLines(sources: AppliedSources): { lines: string[]; problem: string | null } {
  const { applied, skill } = sources;
  if (applied.kind === "missing") return { lines: [`Applied text: ${applied.file} does not exist yet: the skill is served as its paradigm alone.`], problem: null };
  if (applied.kind === "invalid") return { lines: [`Applied text: ${applied.file} is INVALID: ${applied.problem}`], problem: `the applied text is invalid: ${applied.problem}` };
  const triggers = applied.description === skill.description ? "no trigger words" : `trigger words: ${applied.description.slice(skill.description.length).replace(/^ In this codebase, also: /, "")}`;
  return { lines: [`Applied text: ${applied.file}: valid, ${plural(applied.body.split("\n").length, "line")}, ${triggers}.`], problem: null };
}

/**
 * The preview of one skill's applied part. Per check ID of the skill: its
 * status and reason, the evidence (with the folder's enforcers), where the
 * repo's code is flagged today (for an applied ID, with how many places go
 * into the baseline), and a `!` line where the status and the evidence
 * disagree. Then the reviewers, rules and lint rules on those IDs, each rule
 * with its fixtures run.
 */
export function previewApplied(sources: AppliedSources): AppliedPreview {
  const { skill, dir, roles, manifest, rules, lint, flags } = sources;
  const checks = skillChecks(skill);
  const ids = new Set(checks.map((check) => check.id));
  const problems: string[] = [];
  const lines = [`${skill.name}: the applied part in ${dir}, against the repo at ${roles.base}.`, "", `Paradigm: ${paradigmFile(skill.name)} (zita's; never changed by the alignment)`];

  const text = appliedLines(sources);
  lines.push(...text.lines);
  if (text.problem !== null) problems.push(text.problem);
  if (roles.problem !== null) problems.push(`the role map is ${roles.problem === "missing" ? "missing" : `invalid (${roles.problem})`}: map the roles first`);

  const ownRules = rules.rules.filter((rule) => ids.has(rule.check.id));
  const ownLint = lint.rules.filter((rule) => ids.has(rule.check.id));
  const lintFlags = "error" in flags.lint ? null : flags.lint;
  /** The rules and lint rules that flag the repo's code for `id`, and whether its lint rules are left out because lint could not run. */
  const against = (id: string) => {
    const idLint = ownLint.filter((rule) => rule.check.id === id);
    const flaggedBy = [
      ...ownRules.filter((rule) => rule.check.id === id).map((rule) => ({ name: `rule ${rule.id}`, places: flags.rules.get(rule.id)?.places ?? 0 })),
      ...(lintFlags === null ? [] : idLint.map((rule) => ({ name: `lint ${rule.name}`, places: lintFlags.get(rule.name)?.places ?? 0 }))),
    ].filter((by) => by.places > 0);
    return { flaggedBy, lintNotCounted: lintFlags === null && idLint.length > 0 };
  };

  // The check IDs.
  const byId = new Map(sources.evidence.map((entry) => [entry.check.id, entry]));
  const rows = manifest.rows.filter((row) => ids.has(row.check.id));
  const goesAgainst: string[] = [];
  const disagreements: string[] = [];
  lines.push("", `Check IDs (${String(rows.length)}), with their statuses in ${manifest.file}:`);
  for (const row of rows) {
    lines.push(`  ${row.check.id} ${row.check.name}: ${statusText(row)}`, `    protects: ${row.check.protects}`);
    if (row.reason !== null) lines.push(`    reason: ${row.reason}`);
    const entry = byId.get(row.check.id);
    if (entry !== undefined) lines.push(`    evidence: ${describeEvidence(entry)}`);
    const { flaggedBy, lintNotCounted } = against(row.check.id);
    if (flaggedBy.length > 0) {
      const where = flaggedBy.map((by) => `${by.name}: ${plural(by.places, "place")}`).join(", ");
      lines.push(`    the repo goes against it today: ${where}`);
      goesAgainst.push(`${row.check.id}: ${where}`);
      // Old code never holds an applied status back: a person records it in the baseline.
      if (row.status === "applied") {
        const count = plural(flaggedBy.reduce((sum, by) => sum + by.places, 0), "place goes", "places go");
        lines.push(lintNotCounted ? `    applied; at least ${count} into the baseline (lint could not run: its lint rules are not counted)` : `    applied; ${count} into the baseline`);
      }
    }
    const problem = entry === undefined ? null : disagreement(row, entry);
    if (problem !== null) {
      lines.push(`    ! ${problem}`);
      disagreements.push(`${row.check.id}: ${problem}`);
    }
  }

  // The reviewers.
  lines.push("");
  if ("problem" in sources.reviewers) {
    lines.push(`Reviewers: reviewers.json is INVALID: ${sources.reviewers.problem}`);
    problems.push(`reviewers.json is invalid: ${sources.reviewers.problem}`);
  } else {
    const covering = sources.reviewers.filter((reviewer) => reviewer.checks.some((id) => ids.has(id)));
    lines.push(`Reviewers on these IDs (${String(covering.length)}):`);
    for (const reviewer of covering) {
      const off = roleNotMapped(reviewer, roles) ? "off: role not mapped" : "can run";
      lines.push(
        `  ${reviewer.name ?? "?"} (${reviewer.checks.join(", ")}): ${off}; ${scope(reviewer.roles, reviewer.exceptRoles)}; model ${reviewer.model}`,
        reviewer.note === undefined ? "    note: none yet" : `    note: ${reviewer.note}`,
      );
    }
    if (covering.length === 0) lines.push("  none: zita ships no reviewer for them");
  }

  // The rules.
  lines.push("", `Rules on these IDs (${String(ownRules.length)}), from ${rules.dir}:`);
  for (const rule of ownRules) {
    const failures = testRule(rule);
    const off = ruleRoleNotMapped(rule, roles) ? "; off: role not mapped" : "";
    const fixtures = `${plural(rule.fixtures.invalid.length, "invalid example")} and ${plural(rule.fixtures.valid.length, "valid example")}`;
    lines.push(
      `  ${failures.length === 0 ? "ok  " : "FAIL"}  ${rule.id} (${rule.check.id}) [${rule.language}]: ${scope(rule.roles, rule.exceptRoles)}${off}`,
      `      message: ${rule.message}`,
      `      fixtures: ${fixtures}${failures.length === 0 ? ", each behaves" : `; ${plural(failures.length, "does", "do")} not behave:`}`,
      ...failures.map(describeFixture),
      ...flaggedLines(flags.rules.get(rule.id), "      "),
    );
    if (failures.length > 0) problems.push(`rule ${rule.id} fails its fixtures`);
  }
  if (ownRules.length === 0) lines.push("  none");
  if (rules.refused.length > 0) {
    lines.push(`Refused rules (${String(rules.refused.length)}), whatever their ID:`, ...rules.refused.map((refusal) => `  REFUSED ${describeRefusal(rules, refusal)}`));
    problems.push(`${plural(rules.refused.length, "rule is", "rules are")} refused`);
  }

  // The lint rules.
  lines.push("");
  if (lint.problem !== null && lint.problem !== "missing") {
    lines.push(`Lint: ${lint.file} is INVALID: ${lint.problem}`);
    problems.push(`lint.json is invalid: ${lint.problem}`);
  } else {
    lines.push(`Lint rules on these IDs (${String(ownLint.length)}), from ${lint.file}${lint.problem === "missing" ? " (no file yet)" : ""}:`);
    for (const rule of ownLint) {
      const options = rule.options === undefined ? "" : `; options ${JSON.stringify(rule.options)}`;
      const linter = rule.linter === "ruff" ? "; ruff" : "";
      const off = lintOff(rule, lint);
      lines.push(
        `  ${rule.name} (${rule.check.id}): ${scope(rule.roles, rule.exceptRoles)}${options}${linter}${off === null ? "" : `; off: ${off}`}`,
        ...(off === null ? flaggedLines(lintFlags?.get(rule.name), "      ") : []),
      );
    }
    if (ownLint.length === 0) lines.push("  none");
    if ("error" in flags.lint) lines.push(`  Lint could not run on the repo: ${flags.lint.error}`);
    if (lint.refused.length > 0) {
      lines.push(`Refused lint rules (${String(lint.refused.length)}), whatever their ID:`, ...lint.refused.map((refusal) => `  REFUSED ${refusal.rule}: ${refusal.problem}`));
      problems.push(`${plural(lint.refused.length, "lint rule is", "lint rules are")} refused`);
    }
  }

  // The summary.
  lines.push("", `Where the repo goes against these IDs today (${String(goesAgainst.length)}):`, ...(goesAgainst.length === 0 ? ["  nowhere a rule or lint rule here can see"] : goesAgainst.map((line) => `- ${line}`)));
  if (disagreements.length > 0) lines.push("", `Status against evidence (${String(disagreements.length)}):`, ...disagreements.map((line) => `- ${line}`));

  if (manifest.problem !== null) problems.push(`${manifest.file} is ${manifest.problem === "missing" ? "missing: run the check statuses first" : `invalid (${manifest.problem})`}`);
  else if (manifest.flags.length > 0) problems.push(`/zita status would flag ${manifest.file}: ${manifest.flags.map(describeFlag).join(" ")}`);

  const counts = { applied: 0, pending: 0, "not-applicable": 0, none: 0 };
  for (const row of rows) counts[row.status ?? "none"] += 1;
  const enforced = rows.filter((row) => {
    const entry = byId.get(row.check.id);
    return entry !== undefined && canRun(entry);
  }).length;
  lines.push(
    "",
    `${plural(rows.length, "check ID")}: ${String(counts.applied)} applied, ${String(counts.pending)} pending, ${String(counts["not-applicable"])} not-applicable, ${String(counts.none)} undecided; something can enforce ${String(enforced)} of them here.`,
  );
  lines.push("", problems.length === 0 ? "Nothing would be refused or flagged." : `Problems (${String(problems.length)}):`, ...problems.map((problem) => `- ${problem}`));
  return { lines, flagged: problems.length > 0 };
}
