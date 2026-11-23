import { countStatuses, describeFlag, type Manifest } from "./manifest.ts";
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

/** What runs for one ID in this repo. A check that is not applied runs nothing. */
function enforcement(id: string, applied: boolean, reviewers: readonly ReviewerConfig[] | Error, roles: RoleMap, rules: RuleSet): string {
  if (!applied) return "off";
  const offWhenUnmapped = (name: string, unmapped: boolean) => (unmapped ? `${name} (off: role not mapped)` : name);
  const names =
    reviewers instanceof Error
      ? [`reviewers unknown (${REVIEWERS_FILE} is invalid)`]
      : reviewers.flatMap((reviewer, index) =>
          reviewer.checks.includes(id) ? [offWhenUnmapped(reviewerName(reviewer, index), roleNotMapped(reviewer, roles))] : [],
        );
  for (const rule of rules.rules) {
    if (rule.check.id === id) names.push(offWhenUnmapped(`rule ${rule.id}`, ruleRoleNotMapped(rule, roles)));
  }
  const turnEnd = TURN_END_CHECKS.find((check) => check.id === id);
  if (turnEnd !== undefined) names.unshift(offWhenUnmapped("turn-end check", unmappedRoles(roles, turnEnd.roles).length > 0));
  return names.length > 0 ? names.join(", ") : "nothing yet";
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
 * rules, with the ones refused listed after the flags.
 */
export function describeChecks(
  manifest: Manifest,
  reviewers: readonly ReviewerConfig[] | Error,
  roles: RoleMap,
  files: readonly string[],
  rules: RuleSet,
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
    row.reason ?? NONE,
    enforcement(row.check.id, row.status === "applied", reviewers, roles, rules),
  ]);
  lines.push(...table([["ID", "Check", "Status", "Reason", "Enforced by"], ...rows]));

  if (manifest.flags.length > 0) {
    lines.push("", `Flagged (${String(manifest.flags.length)}):`);
    for (const flag of manifest.flags) lines.push(`- ${describeFlag(flag)}`);
  }

  if (rules.refused.length > 0) {
    lines.push("", `Refused rules (${String(rules.refused.length)}), from ${rules.dir}; they do not run:`);
    for (const refusal of rules.refused) lines.push(`- ${describeRefusal(rules, refusal)}`);
  }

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
