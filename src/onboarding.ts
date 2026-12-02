import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { countStatuses, isNotDecided, type Manifest } from "./manifest.ts";
import { ROLE_IDS, type RoleMap } from "./roles.ts";
import type { Applied } from "./skills.ts";
import { checkedByCommand, missingSetting, readProjects, STACK_FILE, type Stack } from "./stack.ts";
import { showValue, type ThresholdSet } from "./thresholds.ts";

/** The progress file inside `.zita/`. */
export const ONBOARDING_FILE = "onboarding.md";

/** The markers around the part zita rewrites. Everything outside them is the skill's notes. */
export const GENERATED_START = "<!-- zita:generated:start — rewritten by zita from .zita/; never edit between these markers -->";
export const GENERATED_END = "<!-- zita:generated:end -->";

const START_PATTERN = /^<!-- zita:generated:start\b.*-->$/gm;
const END_PATTERN = /^<!-- zita:generated:end -->$/gm;

const TITLE = "# zita onboarding";

/** The notes a new file starts with. The `align-harness` skill owns them. */
export const INITIAL_NOTES = [
  "## Decisions",
  "",
  "None yet.",
  "",
  "## Open questions",
  "",
  "None yet.",
  "",
  "## Next steps",
  "",
  "- Install what the tool check lists as missing.",
  "- Map the repo's paths to zita's roles.",
  "",
].join("\n");

/** What the generated part is built from. */
export interface OnboardingFacts {
  roles: RoleMap;
  /** The repo's stack, read against the role map's projects. */
  stack: Stack;
  manifest: Manifest;
  /** Each skill zita serves and what the repo's applied file holds. */
  skills: readonly { name: string; applied: Applied }[];
  thresholds: ThresholdSet;
}

const plural = (count: number, one: string, many: string) => `${String(count)} ${count === 1 ? one : many}`;

function roleStage(map: RoleMap): string {
  if (map.problem === "missing") return "not started: roles.json is missing";
  if (map.problem !== null) return `not done: roles.json is invalid (${map.problem})`;
  const unmapped = ROLE_IDS.filter((role) => !map.mapped.has(role));
  const left = unmapped.length === 0 ? "" : ` (not mapped: ${unmapped.join(", ")})`;
  return `done: ${plural(map.projects.length, "project", "projects")}, ${String(map.mapped.size)} of ${String(ROLE_IDS.length)} roles mapped${left}`;
}

/**
 * The stack stage: done once every project of the role map has an entry,
 * every TypeScript project names its compiler config, and nothing is flagged.
 * An entry with no language marks a project the developer has looked at, in a
 * language zita does not read. What is still not set is listed either way.
 */
function stackStage(stack: Stack, roles: RoleMap): string {
  if (stack.problem === "missing") return `not started: ${STACK_FILE} is missing`;
  if (stack.problem !== null) return `not done: ${STACK_FILE} is invalid (${stack.problem})`;
  const names = roles.projects.map((project) => project.name);
  const entry = (name: string) => stack.projects.get(name);
  const looked = (name: string) => entry(name) !== undefined && entry(name)?.language === null;
  const needed = names.filter((name) => !looked(name)).flatMap((name) => missingSetting(stack, name) ?? []);
  const read = readProjects(stack, roles);
  const optional = [
    ...names.filter(looked).map((name) => `projects.${name}.language`),
    ...names.filter((name) => (entry(name)?.tests ?? null) === null).map((name) => `projects.${name}.tests`),
    // A project a command type-checks, with no command named: BLD-1 is off there.
    ...names.filter((name) => checkedByCommand(entry(name)?.language ?? null) && (entry(name)?.typeCommand ?? null) === null).map((name) => `projects.${name}.types`),
    // The package managers' files (TECH-377): asked of the projects the stack reads, as the checks ask them.
    ...read.filter((name) => (entry(name)?.manifests ?? null) === null).map((name) => `projects.${name}.manifests`),
    ...read.filter((name) => (entry(name)?.installed ?? null) === null).map((name) => `projects.${name}.installed`),
    ...(stack.files.lockfiles === null ? ["files.lockfiles"] : []),
  ];
  const flags = stack.flags.length === 0 ? [] : [`${plural(stack.flags.length, "entry", "entries")} flagged and ignored`];
  const languages = names.flatMap((name) => {
    const language = entry(name)?.language ?? null;
    return language === null ? [] : [`${name} ${language}`];
  });
  if (needed.length > 0 || flags.length > 0) return `not done: ${[...(needed.length > 0 ? [`not set: ${needed.join(", ")}`] : []), ...flags].join("; ")}`;
  const left = optional.length === 0 ? "" : `; not set: ${optional.join(", ")}`;
  return `done: ${plural(names.length, "project", "projects")}${languages.length === 0 ? "" : ` (${languages.join(", ")})`}${left}`;
}

function overrideLines(manifest: Manifest): string[] {
  if (manifest.overrides.size === 0) return ["No check ID overrides whether it blocks."];
  return [
    `Blocking overridden for ${plural(manifest.overrides.size, "check ID", "check IDs")}:`,
    "",
    ...[...manifest.overrides].map(([id, blocking]) => `- ${id}: ${blocking ? "blocks" : "does not block"}`),
  ];
}

function thresholdLines(set: ThresholdSet): string[] {
  const lines =
    set.overrides.length === 0
      ? ["No threshold overridden."]
      : [
          `Overridden: ${plural(set.overrides.length, "threshold", "thresholds")}:`,
          "",
          ...set.overrides.map(
            ({ threshold, value }) => `- ${threshold.name} (${threshold.checks.join(", ")}): ${showValue(threshold, value)}, zita's default ${showValue(threshold, threshold.default)}`,
          ),
        ];
  if (set.problem !== null && set.problem !== "missing") lines.push("", `thresholds.json is invalid (${set.problem}); every threshold keeps zita's default.`);
  else if (set.flags.length > 0) lines.push("", `${plural(set.flags.length, "flag", "flags")} in thresholds.json; \`/zita status\` lists them.`);
  return lines;
}

function statusStage(manifest: Manifest): string {
  if (manifest.problem === "missing") return "not started: checks.json is missing";
  if (manifest.problem !== null) return `not done: checks.json is invalid (${manifest.problem})`;
  const notDecided = manifest.rows.filter(isNotDecided).length;
  if (manifest.flags.length === 0 && notDecided > 0)
    return `in progress: nothing flagged, ${plural(notDecided, "ID is", "IDs are")} pending and not decided yet`;
  if (manifest.flags.length === 0) return "done: every check ID has a status, nothing flagged";
  const none = countStatuses(manifest).none;
  const parts: string[] = [];
  if (none > 0) parts.push(`${plural(none, "ID has", "IDs have")} no status`);
  const other = manifest.flags.length - none;
  if (other > 0) parts.push(plural(other, "other flag", "other flags"));
  return `not done: ${parts.join(", ")}`;
}

function appliedStage(skills: OnboardingFacts["skills"]): string {
  const withFile = skills.filter((skill) => skill.applied.kind === "applied").length;
  const of = `${String(withFile)} of ${plural(skills.length, "skill has", "skills have")} an applied file`;
  if (withFile === skills.length) return `done: ${of}`;
  return `${withFile === 0 ? "not started" : "in progress"}: ${of}`;
}

function skillName(skill: OnboardingFacts["skills"][number]): string {
  return skill.applied.kind === "invalid" ? `${skill.name} (file invalid: ${skill.applied.problem})` : skill.name;
}

/** The part zita writes, markers included. Built only from `.zita/`, so the same repo always gives the same text. */
export function generatedPart(facts: OnboardingFacts): string {
  const { roles, stack, manifest, skills, thresholds } = facts;
  const counts = countStatuses(manifest);
  const withFile = skills.filter((skill) => skill.applied.kind === "applied");
  const without = skills.filter((skill) => skill.applied.kind !== "applied");
  const lines = [
    GENERATED_START,
    "",
    "## Where the setup is",
    "",
    "### Stages",
    "",
    `- Role map: ${roleStage(roles)}`,
    `- The stack: ${stackStage(stack, roles)}`,
    `- Check statuses: ${statusStage(manifest)}`,
    `- Applied text: ${appliedStage(skills)}`,
    "",
    "### Check IDs by status",
    "",
    `${plural(manifest.rows.length, "check ID", "check IDs")}:`,
    "",
    `- applied: ${String(counts.applied)}`,
    `- pending: ${String(counts.pending)}`,
    `- not-applicable: ${String(counts["not-applicable"])}`,
    `- no status: ${String(counts.none)}`,
    "",
  ];
  if (manifest.problem === null && manifest.flags.length > 0) {
    lines.push(`${plural(manifest.flags.length, "flag", "flags")} in checks.json; \`/zita status\` lists them.`, "");
  }
  lines.push(
    "### Skills",
    "",
    `With an applied file (${String(withFile.length)}): ${withFile.length === 0 ? "none" : withFile.map(skillName).join(", ")}`,
    "",
    `Without one (${String(without.length)}): ${without.length === 0 ? "none" : without.map(skillName).join(", ")}`,
    "",
    "### Overrides",
    "",
    ...overrideLines(manifest),
    "",
    ...thresholdLines(thresholds),
    "",
    GENERATED_END,
  );
  return lines.join("\n");
}

/** Where the one generated part sits, or `null` when the markers are missing, repeated or out of order. */
function findGenerated(text: string): { start: number; end: number } | null {
  const starts = [...text.matchAll(START_PATTERN)];
  const ends = [...text.matchAll(END_PATTERN)];
  if (starts.length !== 1 || ends.length !== 1) return null;
  const start = starts[0]!;
  const end = ends[0]!;
  if (start.index > end.index) return null;
  return { start: start.index, end: end.index + end[0].length };
}

/**
 * The file with its generated part replaced and everything else kept. With no
 * file, a new one with the starting notes. When the markers are missing,
 * repeated or out of order, the new part goes on top and the old text is kept
 * whole below it: the notes are never lost.
 */
export function mergeOnboarding(existing: string | null, generated: string): string {
  if (existing === null) return `${TITLE}\n\n${generated}\n\n${INITIAL_NOTES}`;
  const found = findGenerated(existing);
  if (found === null) return `${TITLE}\n\n${generated}\n\n${existing}`;
  return existing.slice(0, found.start) + generated + existing.slice(found.end);
}

/** The notes: everything outside the generated part. */
export function notesOf(text: string): string {
  const found = findGenerated(text);
  return found === null ? text : text.slice(0, found.start) + text.slice(found.end);
}

/** Rewrites the generated part of `<zitaDir>/onboarding.md`, keeping the notes. Writes only when it changes. */
export async function writeOnboarding(zitaDir: string, facts: OnboardingFacts): Promise<{ file: string; text: string; changed: boolean }> {
  const file = join(zitaDir, ONBOARDING_FILE);
  let existing: string | null;
  try {
    existing = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    existing = null;
  }
  const text = mergeOnboarding(existing, generatedPart(facts));
  if (text === existing) return { file, text, changed: false };
  await writeFile(file, text);
  return { file, text, changed: true };
}
