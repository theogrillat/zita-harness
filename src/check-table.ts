import { relative } from "node:path";
import { blocks, sourcesThatBlock } from "./blocking.ts";
import { countStatuses, describeFlag, type Manifest } from "./manifest.ts";
import type { Finding } from "./reviews/review-store.ts";
import { REVIEWERS_FILE, roleNotMapped, type ReviewerConfig } from "./reviews/reviewers.ts";
import { lintOff, lintRoleNotMapped, type LintSet } from "./lint.ts";
import { describeRoleMap } from "./role-table.ts";
import { unmappedRoles, type Role, type RoleMap } from "./roles.ts";
import { describeRefusal, ruleRoleNotMapped, type RuleSet } from "./rules.ts";
import { describePython, type Reach, reachOff, skipNotes } from "./code-scans/python.ts";
import { CODE_SCANS } from "./code-scans/run.ts";
import { type Languages, languagesOf, reachIn } from "./code-scans/stack.ts";
import { describeThresholds, type ThresholdSet } from "./thresholds.ts";
import { describeStack, notTypeScript, stackFlagged, type Stack } from "./stack.ts";
import { JUDGED_CHECKS } from "./judged/run.ts";
import type { Off, StagesHere } from "./turn-end/findings.ts";
import { TURN_END_CHECKS } from "./turn-end/run.ts";
import { describeOrigin, TYPE_CHECK, type ProjectInfo, type TypedProblems, type TypeScriptOrigin } from "./type-check.ts";
import { describeTypeCommands, typeCheckReach, type ShownTypeCommand } from "./type-command.ts";
import { describeZonesOff, zoneIsOn, zoneOf, type ZoneView } from "./zones.ts";

/** What `/zita status` shows, and whether anything in it is flagged. */
export interface CheckReport {
  text: string;
  flagged: boolean;
}

const NONE = "-";
const ROLE_NOT_MAPPED = "role not mapped";

/** Why a check is off here: a role it needs is not mapped, else `other` when given, else null. */
function offReason(roles: RoleMap, needed: readonly Role[], other: string | null): string | null {
  return unmappedRoles(roles, needed).length > 0 ? ROLE_NOT_MAPPED : other;
}

/** What `/zita status` says about Python: the Python projects, or why none is read. */
function pythonLines(stack: Stack, roles: RoleMap, running: readonly string[]): string[] {
  const python = describePython(
    stack,
    roles.projects.map((project) => project.name),
    running,
  );
  return python === null ? [] : ["", python];
}

/** The projects a code scan or judged check skips, and why, after its blocking tag. */
function skippedNote(reach: Reach, stack: Stack): string {
  return skipNotes(reach, stack)
    .map((note) => `; off in ${note}`)
    .join("");
}

function reviewerName(reviewer: ReviewerConfig, index: number): string {
  return `reviewer ${reviewer.name ?? `#${String(index + 1)}`}`;
}

/**
 * What runs for one ID in this repo, each enforcer tagged with whether its
 * findings block. A check that is not applied runs nothing.
 */
function enforcement(
  id: string,
  manifest: Manifest,
  reviewers: readonly ReviewerConfig[] | Error,
  roles: RoleMap,
  rules: RuleSet,
  lint: LintSet,
  unavailable: ReadonlyMap<string, Off>,
  zones: readonly ZoneView[],
  narrowed: ReadonlyMap<string, StagesHere>,
  offIn: ReadonlyMap<string, string>,
  stack: Stack,
  languages: Languages,
  typeCommands: readonly ShownTypeCommand[] | undefined,
): string {
  if (!manifest.applied.has(id)) return "off";
  const zone = zoneOf(id);
  if (zone !== null && !zoneIsOn(zones, id)) return `off: zone ${zone} off`;
  /** `blocking` is undefined when each finding says for itself, as the turn-end checks' do with no override. */
  /** `off` is why the enforcer does not run here, or null; `note` follows the blocking tag. */
  const tagged = (name: string, off: string | null, blocking: boolean | undefined, note = "") => {
    if (off !== null) return `${name} (off: ${off})`;
    if (blocking === undefined) return `${name} (blocking set per finding${note})`;
    return `${name} (${blocking ? "blocks" : "does not block"}${note})`;
  };
  const names =
    reviewers instanceof Error
      ? [`reviewers unknown (${REVIEWERS_FILE} is invalid)`]
      : reviewers.flatMap((reviewer, index) =>
          reviewer.checks.includes(id)
            ? [
                tagged(
                  reviewerName(reviewer, index),
                  roleNotMapped(reviewer, roles) ? ROLE_NOT_MAPPED : null,
                  blocks("reviewer", reviewer.checks.filter((check) => manifest.applied.has(check)), manifest.overrides),
                ),
              ]
            : [],
        );
  for (const rule of rules.rules) {
    if (rule.check.id === id) names.push(tagged(`rule ${rule.id}`, ruleRoleNotMapped(rule, roles) ? ROLE_NOT_MAPPED : null, blocks("rule", [id], manifest.overrides)));
  }
  for (const rule of lint.rules) {
    if (rule.check.id === id) names.push(tagged(`lint ${rule.name}`, lintRoleNotMapped(rule, roles) ? ROLE_NOT_MAPPED : lintOff(rule, lint), blocks("lint", [id], manifest.overrides)));
  }
  if (id === TYPE_CHECK.id) {
    const reach = typeCheckReach(stack, roles, typeCommands);
    names.push(tagged("type check", reach.off, blocks("types", [id], manifest.overrides), reach.off === null ? reach.skips.map((skip) => `; off in ${skip}`).join("") : ""));
  }
  const turnEnd = TURN_END_CHECKS.find((check) => check.id === id);
  if (turnEnd !== undefined) {
    const here = narrowed.get(id);
    const stages = here?.stages ?? turnEnd.stages;
    names.unshift(
      tagged(
        stages?.length === 1 ? `${stages[0]!} check` : "turn-end check",
        offReason(roles, turnEnd.roles, unavailable.get(id)?.tag ?? null),
        manifest.overrides.get(id),
        `${here === undefined ? "" : `; ${here.reason}`}${offIn.has(id) ? `; ${offIn.get(id)!}` : ""}`,
      ),
    );
  }
  const scan = CODE_SCANS.find((codeScan) => codeScan.id === id);
  const reach = reachIn(id, languages);
  const off = reachOff(reach, stack);
  if (scan !== undefined) names.unshift(tagged("code scan", offReason(roles, scan.roles, off), manifest.overrides.get(id) ?? scan.blocking, skippedNote(reach, stack)));
  const judged = JUDGED_CHECKS.find((check) => check.id === id);
  if (judged !== undefined) names.unshift(tagged("judged check, turn end", offReason(roles, judged.roles, off), manifest.overrides.get(id) ?? false, skippedNote(reach, stack)));
  return names.length > 0 ? names.join(", ") : "nothing yet";
}

/** The Blocks cell: the repo's override, marked, or zita's default. */
function blockingCell(override: boolean | null): string {
  if (override === null) return "default";
  return override ? "yes (override)" : "no (override)";
}

function table(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) =>
    row
      .map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]!)))
      .join("  ")
      .trimEnd(),
  );
}

/** What the type check runs with: zita's own TypeScript, and the projects loaded in this session. */
export interface TypeCheckState {
  /** The TypeScript a project is checked with when the stack names no compiler for it. */
  own: TypeScriptOrigin;
  projects: readonly ProjectInfo[];
  /** The stack's TypeScript projects that name a config that is not there, or a compiler that does not load. */
  problems: readonly TypedProblems[];
  /** The projects a command of the repo's checks, each with its checker's version on this machine, or why the type check is off there. */
  commands: readonly ShownTypeCommand[];
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function describeTypes(types: TypeCheckState, root: string): string[] {
  const lines = [
    `Type check (${TYPE_CHECK.id}): each project is read with the configs its typeConfig names in .zita/stack.json, and checked with the TypeScript its types.compiler names, else zita's own (TypeScript ${types.own.version}, ${types.own.path}).`,
  ];
  for (const project of types.problems) {
    for (const config of project.missingConfigs) lines.push(`- ${project.name}: typeConfig ${config} is not found: nothing is read with it. Fix it in .zita/stack.json.`);
    if (project.unloadable !== null) lines.push(`- ${project.name}: types.compiler ${project.unloadable} could not be loaded: zita's own TypeScript checks the project. Install it, or fix it in .zita/stack.json.`);
  }
  lines.push(...describeTypeCommands(types.commands));
  if (types.projects.length === 0) lines.push("No TypeScript project loaded in this session yet: the first edit in a project loads it.");
  for (const project of types.projects) {
    const loads = project.loads === 1 ? "loaded once" : `loaded ${String(project.loads)} times`;
    lines.push(
      `- ${relative(root, project.config) || project.config}: ${describeOrigin(project.typescript)}, ${String(project.files)} files, ${loads} in ${seconds(project.loadMs)}, ${String(project.checks)} check${project.checks === 1 ? "" : "s"}, last ${seconds(project.lastCheckMs)}`,
    );
  }
  return lines;
}

/**
 * `/zita status`: per check ID, its name, status, reason and what enforces it
 * here; then every flag; then the counts by status. Before the table, the
 * role map and how many of `files` play no role. `reviewers` is the repo's
 * reviewer list, or the error that kept it from loading; `rules` the repo's
 * rules, with the ones refused listed after the flags; `lint` the repo's lint
 * mapping, its refusals listed likewise; `disputes` the findings
 * the agent disputed in this session, still open; `unavailable` the applied
 * checks that cannot run here, such as for a missing tool, with the reason;
 * `narrowed` the applied checks this repo keeps to fewer stages, with why;
 * `offIn` the applied checks off in some of its projects, with where and why;
 * `stack` the repo's `.zita/stack.json`, listed with its flags: it says which
 * projects are read as TypeScript or Python;
 * `thresholds` the repo's threshold overrides, each shown beside zita's default;
 * `zones` each zone's state in this session and why.
 */
export function describeChecks(
  manifest: Manifest,
  reviewers: readonly ReviewerConfig[] | Error,
  roles: RoleMap,
  files: readonly string[],
  rules: RuleSet,
  lint: LintSet,
  stack: Stack,
  disputes: readonly { finding: Finding; reason: string }[] = [],
  types: TypeCheckState | null = null,
  unavailable: ReadonlyMap<string, Off> = new Map(),
  thresholds: ThresholdSet | null = null,
  zones: readonly ZoneView[] = [],
  narrowed: ReadonlyMap<string, StagesHere> = new Map(),
  offIn: ReadonlyMap<string, string> = new Map(),
): CheckReport {
  const languages = languagesOf(stack, roles);
  const lines: string[] = [];
  if (manifest.problem === "missing") lines.push(`No ${manifest.file}: no check ID has a status.`);
  else if (manifest.problem !== null) lines.push(`${manifest.file} is invalid: ${manifest.problem}. Every check ID counts as having no status.`);
  else lines.push(`Check statuses from ${manifest.file}`);
  if (reviewers instanceof Error) lines.push(`Reviewers not loaded: ${reviewers.message}`);
  lines.push("", ...describeRoleMap(roles, files), "");

  const rows = manifest.rows.map((row) => [
    row.check.id,
    row.check.name,
    row.status ?? "NO STATUS",
    blockingCell(row.blocking),
    row.reason ?? NONE,
    enforcement(row.check.id, manifest, reviewers, roles, rules, lint, unavailable, zones, narrowed, offIn, stack, languages, types?.commands),
  ]);
  lines.push(...table([["ID", "Check", "Status", "Blocks", "Reason", "Enforced by"], ...rows]));
  lines.push(
    "",
    `Blocks: by default, findings from ${sourcesThatBlock(true)} block (fix or dispute) and findings from ${sourcesThatBlock(false)} do not (accept or reject); each turn-end check sets it per finding. "(override)" marks a value set in ${manifest.file}; it applies to every finding of that ID. A reviewer's finding blocks when any applied ID the reviewer lists blocks.`,
  );
  const overridden = manifest.rows.filter((row) => row.blocking !== null).length;
  if (overridden > 0) lines.push(`${String(overridden)} check ID${overridden === 1 ? "" : "s"} override${overridden === 1 ? "s" : ""} zita's blocking default.`);
  const running = [...CODE_SCANS, ...JUDGED_CHECKS].filter((scan) => manifest.applied.has(scan.id) && zoneIsOn(zones, scan.id)).map((scan) => scan.id);
  const neither = languages.notTypeScript.filter((project) => !languages.python.includes(project));
  if (neither.length > 0) {
    lines.push(
      "",
      `Not read as TypeScript: ${neither.join(", ")}. ${notTypeScript(stack, neither).reason}. The type check and the code scans skip ${neither.length === 1 ? "it" : "them"}, so these applied checks are off there: ${[...(manifest.applied.has(TYPE_CHECK.id) && zoneIsOn(zones, TYPE_CHECK.id) ? [TYPE_CHECK.id] : []), ...running].join(", ") || "none"}.`,
    );
  }
  lines.push(...pythonLines(stack, roles, running));

  const zonesOff = describeZonesOff(zones);
  lines.push("", zonesOff.length === 0 ? "Every zone is on." : `Zones off (${String(zonesOff.length)}); their applied checks do not run:`, ...zonesOff);

  if (manifest.flags.length > 0) {
    lines.push("", `Flagged (${String(manifest.flags.length)}):`);
    for (const flag of manifest.flags) lines.push(`- ${describeFlag(flag)}`);
  }

  if (thresholds !== null) lines.push("", ...describeThresholds(thresholds));
  lines.push("", ...describeStack(stack));

  if (rules.refused.length > 0) {
    lines.push("", `Refused rules (${String(rules.refused.length)}), from ${rules.dir}; they do not run:`);
    for (const refusal of rules.refused) lines.push(`- ${describeRefusal(rules, refusal)}`);
  }

  if (types !== null) lines.push("", ...describeTypes(types, roles.base));

  const lintInvalid = lint.problem !== null && lint.problem !== "missing";
  if (lintInvalid) lines.push("", `${lint.file} is invalid: ${lint.problem ?? ""}. No lint rule runs.`);
  if (lint.refused.length > 0) {
    lines.push("", `Refused lint rules (${String(lint.refused.length)}), from ${lint.file}; they do not run:`);
    for (const refusal of lint.refused) lines.push(`- ${refusal.rule}: ${refusal.problem}`);
  }

  if (unavailable.size > 0) {
    lines.push("", `Off here, though applied (${String(unavailable.size)}):`);
    for (const [id, off] of unavailable) lines.push(`- ${id}: ${off.reason}`);
  }

  lines.push("", `Open disputes in this session: ${String(disputes.length)}`);
  for (const { finding, reason } of disputes)
    lines.push(`- ${finding.file}:${String(finding.line)} ${finding.title}: "${reason}"`);

  const counts = countStatuses(manifest);
  lines.push(
    "",
    `${String(manifest.rows.length)} check IDs: ${String(counts.applied)} applied, ${String(counts["not-applicable"])} not-applicable, ${String(counts.pending)} pending, ${String(counts.none)} with no status.`,
  );
  return {
    text: lines.join("\n"),
    flagged:
      manifest.flags.length > 0 ||
      (thresholds !== null && (thresholds.flags.length > 0 || (thresholds.problem !== null && thresholds.problem !== "missing"))) || (manifest.problem !== null && manifest.problem !== "missing") || reviewers instanceof Error || rules.refused.length > 0 || lintInvalid || lint.refused.length > 0 || (roles.problem !== null && roles.problem !== "missing") || stackFlagged(stack) || (types !== null && (types.problems.length > 0 || types.commands.some((command) => command.kind === "missing"))),
  };
}
