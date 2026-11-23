import { blocks, sourcesThatBlock } from "./blocking.ts";
import { countStatuses, describeFlag, type Manifest } from "./manifest.ts";
import type { Finding } from "./reviews/review-store.ts";
import { REVIEWERS_FILE, roleNotMapped, type ReviewerConfig } from "./reviews/reviewers.ts";
import { describeRoleMap } from "./role-table.ts";
import { unmappedRoles, type RoleMap } from "./roles.ts";
import { describeRefusal, ruleRoleNotMapped, type RuleSet } from "./rules.ts";
import { TURN_END_CHECKS } from "./turn-end/run.ts";

/** What `/zita status` shows, and whether anything in it is flagged. */
export interface CheckReport {
  text: string;
  flagged: boolean;
}

const NONE = "-";

function reviewerName(reviewer: ReviewerConfig, index: number): string {
  return `reviewer ${reviewer.name ?? `#${String(index + 1)}`}`;
}

/**
 * What runs for one ID in this repo, each enforcer tagged with whether its
 * findings block. A check that is not applied runs nothing.
 */
function enforcement(id: string, manifest: Manifest, reviewers: readonly ReviewerConfig[] | Error, roles: RoleMap, rules: RuleSet): string {
  if (!manifest.applied.has(id)) return "off";
  /** `blocking` is undefined when each finding says for itself, as the turn-end checks' do with no override. */
  const tagged = (name: string, unmapped: boolean, blocking: boolean | undefined) => {
    if (unmapped) return `${name} (off: role not mapped)`;
    if (blocking === undefined) return `${name} (blocking set per finding)`;
    return `${name} (${blocking ? "blocks" : "does not block"})`;
  };
  const names =
    reviewers instanceof Error
      ? [`reviewers unknown (${REVIEWERS_FILE} is invalid)`]
      : reviewers.flatMap((reviewer, index) =>
          reviewer.checks.includes(id)
            ? [
                tagged(
                  reviewerName(reviewer, index),
                  roleNotMapped(reviewer, roles),
                  blocks("reviewer", reviewer.checks.filter((check) => manifest.applied.has(check)), manifest.overrides),
                ),
              ]
            : [],
        );
  for (const rule of rules.rules) {
    if (rule.check.id === id) names.push(tagged(`rule ${rule.id}`, ruleRoleNotMapped(rule, roles), blocks("rule", [id], manifest.overrides)));
  }
  const turnEnd = TURN_END_CHECKS.find((check) => check.id === id);
  if (turnEnd !== undefined)
    names.unshift(tagged("turn-end check", unmappedRoles(roles, turnEnd.roles).length > 0, manifest.overrides.get(id)));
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

/**
 * `/zita status`: per check ID, its name, status, reason and what enforces it
 * here; then every flag; then the counts by status. Before the table, the
 * role map and how many of `files` play no role. `reviewers` is the repo's
 * reviewer list, or the error that kept it from loading; `rules` the repo's
 * rules, with the ones refused listed after the flags; `disputes` the findings
 * the agent disputed in this session, still open.
 */
export function describeChecks(
  manifest: Manifest,
  reviewers: readonly ReviewerConfig[] | Error,
  roles: RoleMap,
  files: readonly string[],
  rules: RuleSet,
  disputes: readonly { finding: Finding; reason: string }[] = [],
): CheckReport {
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
    enforcement(row.check.id, manifest, reviewers, roles, rules),
  ]);
  lines.push(...table([["ID", "Check", "Status", "Blocks", "Reason", "Enforced by"], ...rows]));
  lines.push(
    "",
    `Blocks: by default, findings from ${sourcesThatBlock(true)} block (fix or dispute) and findings from ${sourcesThatBlock(false)} do not (accept or reject); each turn-end check sets it per finding. "(override)" marks a value set in ${manifest.file}; it applies to every finding of that ID. A reviewer's finding blocks when any applied ID the reviewer lists blocks.`,
  );
  const overridden = manifest.rows.filter((row) => row.blocking !== null).length;
  if (overridden > 0) lines.push(`${String(overridden)} check ID${overridden === 1 ? "" : "s"} override${overridden === 1 ? "s" : ""} zita's blocking default.`);

  if (manifest.flags.length > 0) {
    lines.push("", `Flagged (${String(manifest.flags.length)}):`);
    for (const flag of manifest.flags) lines.push(`- ${describeFlag(flag)}`);
  }

  if (rules.refused.length > 0) {
    lines.push("", `Refused rules (${String(rules.refused.length)}), from ${rules.dir}; they do not run:`);
    for (const refusal of rules.refused) lines.push(`- ${describeRefusal(rules, refusal)}`);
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
    flagged: manifest.flags.length > 0 || (manifest.problem !== null && manifest.problem !== "missing") || reviewers instanceof Error || rules.refused.length > 0 || (roles.problem !== null && roles.problem !== "missing"),
  };
}
