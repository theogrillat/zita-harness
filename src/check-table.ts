import { countStatuses, describeFlag, type Manifest } from "./manifest.ts";
import { REVIEWERS_FILE, type ReviewerConfig } from "./reviews/reviewers.ts";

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
function enforcement(id: string, applied: boolean, reviewers: readonly ReviewerConfig[] | Error): string {
  if (!applied) return "off";
  if (reviewers instanceof Error) return `unknown (${REVIEWERS_FILE} is invalid)`;
  const names = reviewers.flatMap((reviewer, index) => (reviewer.checks.includes(id) ? [reviewerName(reviewer, index)] : []));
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
 * here; then every flag; then the counts by status. `reviewers` is the repo's
 * reviewer list, or the error that kept it from loading.
 */
export function describeChecks(manifest: Manifest, reviewers: readonly ReviewerConfig[] | Error): CheckReport {
  const lines: string[] = [];
  if (manifest.problem === "missing") lines.push(`No ${manifest.file}: no check ID has a status.`);
  else if (manifest.problem !== null) lines.push(`${manifest.file} is invalid: ${manifest.problem}. Every check ID counts as having no status.`);
  else lines.push(`Check statuses from ${manifest.file}`);
  if (reviewers instanceof Error) lines.push(`Reviewers not loaded: ${reviewers.message}`);
  lines.push("");

  const rows = manifest.rows.map((row) => [
    row.check.id,
    row.check.name,
    row.status ?? "NO STATUS",
    row.reason ?? NONE,
    enforcement(row.check.id, row.status === "applied", reviewers),
  ]);
  lines.push(...table([["ID", "Check", "Status", "Reason", "Enforced by"], ...rows]));

  if (manifest.flags.length > 0) {
    lines.push("", `Flagged (${String(manifest.flags.length)}):`);
    for (const flag of manifest.flags) lines.push(`- ${describeFlag(flag)}`);
  }

  const counts = countStatuses(manifest);
  lines.push(
    "",
    `${String(manifest.rows.length)} check IDs: ${String(counts.applied)} applied, ${String(counts["not-applicable"])} not-applicable, ${String(counts.pending)} pending, ${String(counts.none)} with no status.`,
  );
  return {
    text: lines.join("\n"),
    flagged: manifest.flags.length > 0 || (manifest.problem !== null && manifest.problem !== "missing") || reviewers instanceof Error,
  };
}
