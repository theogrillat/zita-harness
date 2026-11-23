/**
 * What a manifest says about each check ID, beside the evidence, grouped by
 * the skill each ID belongs to: shown before the statuses are agreed.
 *
 * `zita statuses <file>` prints it for a proposed manifest or for
 * `.zita/checks.json`, and the `align-harness` skill shows it to the developer
 * one skill at a time.
 */
import { canRun, describeEvidence, type Evidence } from "./check-evidence.ts";
import { countStatuses, describeFlag, isNotDecided, type CheckRow, type Manifest } from "./manifest.ts";
import { SKILLS } from "./skills.ts";

/** The preview, and whether `/zita status` would flag anything in the manifest. */
export interface ManifestPreview {
  lines: string[];
  /** True when the file is invalid or `/zita status` would flag it: an ID with no status, an unknown ID, a status with no reason. */
  flagged: boolean;
}

const plural = (count: number, one: string, many = `${one}s`) => `${String(count)} ${count === 1 ? one : many}`;

/** Where the status and the evidence disagree: a status that says a check runs when nothing can run it, or a missing reason. */
export function disagreement(row: CheckRow, evidence: Evidence): string | null {
  if (row.status !== "applied") return null;
  if (evidence.enforcers.length === 0) return "applied, but nothing enforces it here: applied runs nothing. Make it pending until a reviewer, rule or lint rule enforces it.";
  if (!canRun(evidence)) return "applied, but everything that would enforce it is off here: make it pending, or remove the cause (map the role, install the tool).";
  if (row.reason === null) return "applied with no reason: say what enforces it here.";
  return null;
}

/** The skills in the order zita serves them, then any skill a check names that zita does not serve. */
function skillOrder(rows: readonly CheckRow[]): string[] {
  const names = SKILLS.map((skill) => skill.name);
  for (const row of rows) if (!names.includes(row.check.skill)) names.push(row.check.skill);
  return names.filter((name) => rows.some((row) => row.check.skill === name));
}

function statusText(row: CheckRow): string {
  if (row.status === null) return "UNDECIDED (no status: new in this zita, or not proposed yet)";
  if (isNotDecided(row)) return "pending, not decided yet";
  return row.status;
}

function groupSummary(rows: readonly CheckRow[]): string {
  const count = (test: (row: CheckRow) => boolean) => rows.filter(test).length;
  const parts = [
    `${String(count((row) => row.status === "applied"))} applied`,
    `${String(count((row) => row.status === "pending" && !isNotDecided(row)))} pending`,
    `${String(count((row) => row.status === "not-applicable"))} not-applicable`,
  ];
  const notDecided = count(isNotDecided);
  if (notDecided > 0) parts.push(`${String(notDecided)} not decided yet`);
  const undecided = count((row) => row.status === null);
  if (undecided > 0) parts.push(`${String(undecided)} UNDECIDED`);
  return parts.join(", ");
}

/**
 * The preview of `manifest` beside `evidence`, one entry per check ID zita
 * defines, grouped by skill. A file with a problem gives no status: every ID
 * shows as undecided, with the evidence, so a first proposal can start from it.
 */
export function previewManifest(manifest: Manifest, evidence: readonly Evidence[]): ManifestPreview {
  const lines: string[] = [];
  if (manifest.problem === "missing") lines.push(`${manifest.file} does not exist: every check ID is undecided. The evidence for each follows.`);
  else if (manifest.problem !== null) lines.push(`${manifest.file} is invalid: ${manifest.problem}`, "Every check ID counts as undecided. Fix it and run this again.");
  else lines.push(`Check statuses from ${manifest.file}, beside the evidence in this repo.`);

  const byId = new Map(evidence.map((entry) => [entry.check.id, entry]));
  const disagreements: string[] = [];
  for (const skill of skillOrder(manifest.rows)) {
    const rows = manifest.rows.filter((row) => row.check.skill === skill);
    lines.push("", `${skill}: ${plural(rows.length, "check ID")} (${groupSummary(rows)})`);
    for (const row of rows) {
      const entry = byId.get(row.check.id);
      lines.push(`  ${row.check.id} ${row.check.name}: ${statusText(row)}`, `    protects: ${row.check.protects}`);
      if (row.reason !== null) lines.push(`    reason: ${row.reason}`);
      if (entry === undefined) continue;
      lines.push(`    evidence: ${describeEvidence(entry)}`);
      const problem = disagreement(row, entry);
      if (problem !== null) {
        lines.push(`    ! ${problem}`);
        disagreements.push(`${row.check.id}: ${problem}`);
      }
    }
  }

  const undecided = manifest.rows.filter((row) => row.status === null).map((row) => row.check.id);
  const notDecided = manifest.rows.filter(isNotDecided).map((row) => row.check.id);
  lines.push("");
  if (manifest.problem === null) lines.push(`Undecided (${String(undecided.length)}): ${undecided.length === 0 ? "none" : undecided.join(", ")}`);
  lines.push(`Not decided yet (${String(notDecided.length)}): ${notDecided.length === 0 ? "none" : notDecided.join(", ")}`);

  const invalid = manifest.problem !== null && manifest.problem !== "missing";
  const flags = manifest.problem === null ? manifest.flags : [];
  lines.push("");
  if (manifest.problem !== null) lines.push(`/zita status would flag it: ${invalid ? "the file is invalid" : "the file is missing, so no ID has a status"}.`);
  else if (flags.length === 0) lines.push("/zita status would flag nothing in it.");
  else lines.push(`/zita status would flag (${String(flags.length)}):`, ...flags.map((flag) => `- ${describeFlag(flag)}`));

  if (disagreements.length > 0) lines.push("", `Status against evidence (${String(disagreements.length)}):`, ...disagreements.map((line) => `- ${line}`));

  const counts = countStatuses(manifest);
  lines.push(
    "",
    `${plural(manifest.rows.length, "check ID")}: ${String(counts.applied)} applied, ${String(counts.pending - notDecided.length)} pending, ${String(counts["not-applicable"])} not-applicable, ${String(notDecided.length)} not decided yet, ${String(counts.none)} undecided.`,
  );
  return { lines, flagged: manifest.problem !== null || manifest.flags.length > 0 };
}
