/**
 * The findings summary: what the findings log says, for improving the skills.
 *
 * It reads the log of one checkout (`findings.jsonl` in zita's folder for it,
 * on the machine) and never changes it. Findings are grouped by the skill that
 * teaches their fix, then by check, and each check shows how often the agent
 * rejected or disputed its findings, with the latest reasons.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { findCheck } from "./checks.ts";
import { repoHome } from "./home.ts";
import { findGitRoot } from "./locate.ts";
import { VERDICTS } from "./turn-end/disputes.ts";
import { FINDINGS_LOG } from "./turn-end/log.ts";

const RunSchema = z.object({ type: z.literal("run"), time: z.string(), stage: z.string() });
const FindingSchema = z.object({
  type: z.literal("finding"),
  time: z.string(),
  stage: z.string(),
  check: z.string(),
  file: z.string().optional(),
});
const DecisionSchema = z.object({
  type: z.literal("decision"),
  time: z.string(),
  stage: z.string(),
  check: z.string().nullable(),
  decision: z.enum(["accept", "reject", "dispute"]),
  reason: z.string(),
});
const SettlementSchema = z.object({
  type: z.literal("settlement"),
  time: z.string(),
  check: z.string(),
  state: z.enum(VERDICTS),
});
/** One line of the findings log: a run, a finding of that run, the agent's decision on a finding, or a dispute's settlement. */
const LogRecordSchema = z.discriminatedUnion("type", [RunSchema, FindingSchema, DecisionSchema, SettlementSchema]);
type LogRecord = z.infer<typeof LogRecordSchema>;
type LoggedSettlement = z.infer<typeof SettlementSchema>;
type LoggedFinding = z.infer<typeof FindingSchema>;
type LoggedDecision = z.infer<typeof DecisionSchema>;

/** Where a reviewer's finding goes when its title names none of the IDs the reviewer covers. */
export const NO_CHECK = "(no check)";
/** Where a check zita does not define goes, such as an ID dropped since it was logged. */
export const UNKNOWN_SKILL = "(unknown skill)";
/** How many of the latest rejection and dispute reasons each check shows. */
export const REASONS_SHOWN = 3;

/** How often findings came up, and what the agent decided on them. */
export interface Counts {
  /** The gate runs that logged a finding, plus the findings the agent decided after an edit. */
  fired: number;
  /** The runs (turn end, commit, push) that logged a finding. */
  runs: number;
  /** The different files those findings were in. */
  files: number;
  decided: number;
  rejected: number;
  disputed: number;
  /** Disputes settled as wrong here (waived) or right (upheld), by a person or the judge. */
  waived: number;
  upheld: number;
}

export interface Reason {
  time: string;
  decision: "reject" | "dispute";
  reason: string;
}

export interface CheckSummary extends Counts {
  /** A check ID, or `NO_CHECK`. */
  check: string;
  /** The check's name, when zita defines it. */
  name?: string;
  /** The latest rejection and dispute reasons, newest first, at most `REASONS_SHOWN`. */
  reasons: Reason[];
}

export interface SkillSummary extends Counts {
  /** A zita skill, `UNKNOWN_SKILL`, or `NO_CHECK`. */
  skill: string;
  checks: CheckSummary[];
}

export interface Summary {
  /** The day it starts at, `YYYY-MM-DD`, or null for the whole log. */
  since: string | null;
  runs: number;
  stages: Record<string, number>;
  decisions: number;
  /** The days of the first and the last line read, or null when nothing was read. */
  days: { first: string; last: string } | null;
  skills: SkillSummary[];
  /** Lines of the log that could not be read and were left out. */
  unreadable: number;
}

/** A run is known by when it happened and at which stage: all its lines share both. */
const runOf = (record: { time: string; stage: string }) => `${record.time} ${record.stage}`;
const DAY = "YYYY-MM-DD".length;

function counts(findings: readonly LoggedFinding[], decisions: readonly LoggedDecision[], settlements: readonly LoggedSettlement[]): Counts {
  const runs = new Set(findings.map(runOf)).size;
  return {
    // A turn-end decision is on a finding a run already counted.
    fired: runs + decisions.filter((decision) => decision.stage === "edit").length,
    runs,
    files: new Set(findings.flatMap((finding) => (finding.file === undefined ? [] : [finding.file]))).size,
    decided: decisions.length,
    rejected: decisions.filter((decision) => decision.decision === "reject").length,
    disputed: decisions.filter((decision) => decision.decision === "dispute").length,
    waived: settlements.filter((settlement) => settlement.state === "waived").length,
    upheld: settlements.filter((settlement) => settlement.state === "upheld").length,
  };
}

const byMost = <Row extends Counts>(name: (row: Row) => string) => (left: Row, right: Row) =>
  right.fired - left.fired || right.decided - left.decided || name(left).localeCompare(name(right));

function skillOf(check: string): string {
  if (check === NO_CHECK) return NO_CHECK;
  return findCheck(check)?.skill ?? UNKNOWN_SKILL;
}

/**
 * Turns the log's records into the summary. A finding left unfixed is logged
 * again by every run, so gate findings count by the runs that saw them and
 * the files they were in, not by their lines. Each decision counts once.
 */
export function summarize(records: readonly LogRecord[], since: string | null = null, unreadable = 0): Summary {
  const kept = records.filter((record) => since === null || record.time >= since);
  const runs = kept.filter((record) => record.type === "run");
  const findings = kept.filter((record) => record.type === "finding");
  const decisions = kept.filter((record) => record.type === "decision");
  const settlements = kept.filter((record) => record.type === "settlement");
  const checkOf = (record: LoggedFinding | LoggedDecision | LoggedSettlement) => record.check ?? NO_CHECK;

  const checks = [...new Set([...findings, ...decisions, ...settlements].map(checkOf))];
  const perCheck = checks.map((check): CheckSummary => {
    const mine = decisions.filter((decision) => checkOf(decision) === check);
    const name = findCheck(check)?.name;
    return {
      check,
      ...(name === undefined ? {} : { name }),
      ...counts(
        findings.filter((finding) => checkOf(finding) === check),
        mine,
        settlements.filter((settlement) => checkOf(settlement) === check),
      ),
      reasons: mine
        .flatMap((decision): Reason[] =>
          decision.decision === "accept" ? [] : [{ time: decision.time, decision: decision.decision, reason: decision.reason }],
        )
        .toSorted((left, right) => right.time.localeCompare(left.time))
        .slice(0, REASONS_SHOWN),
    };
  });
  const skills = [...new Set(perCheck.map((row) => skillOf(row.check)))].map((skill): SkillSummary => {
    const inSkill = (record: LoggedFinding | LoggedDecision | LoggedSettlement) => skillOf(checkOf(record)) === skill;
    return {
      skill,
      ...counts(findings.filter(inSkill), decisions.filter(inSkill), settlements.filter(inSkill)),
      checks: perCheck.filter((row) => skillOf(row.check) === skill).toSorted(byMost((row) => row.check)),
    };
  });

  const days = kept.map((record) => record.time.slice(0, DAY)).sort();
  const first = days[0];
  const last = days.at(-1);
  return {
    since,
    runs: runs.length,
    stages: Object.fromEntries([...new Set(runs.map((run) => run.stage))].map((stage) => [stage, runs.filter((run) => run.stage === stage).length])),
    decisions: decisions.length,
    days: first === undefined || last === undefined ? null : { first, last },
    skills: skills.toSorted(byMost((row) => row.skill)),
    unreadable,
  };
}

/** Reads the log's text into records. A line that is not one of the log's records is counted and left out. */
export function parseLog(text: string): { records: LogRecord[]; unreadable: number } {
  const records: LogRecord[] = [];
  let unreadable = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      unreadable += 1;
      continue;
    }
    const parsed = LogRecordSchema.safeParse(value);
    if (parsed.success) records.push(parsed.data);
    else unreadable += 1;
  }
  return { records, unreadable };
}

const plural = (count: number, word: string) => `${String(count)} ${word}${count === 1 ? "" : "s"}`;
const NUMBER = 8;
const num = (value: number) => String(value).padStart(NUMBER);
/** A share of the decided findings: count and percent, or a dash when none was decided. */
const share = (part: number, whole: number) =>
  `${String(part).padStart(NUMBER - 1)} ${whole === 0 ? "  -" : `${String(Math.round((part / whole) * 100)).padStart(3)}%`}`;

const unreadableNote = (count: number) =>
  `${plural(count, "line")} of the log could not be read and ${count === 1 ? "was" : "were"} left out.`;

function row(counts: Counts, what: string): string {
  return `  ${num(counts.fired)}${num(counts.runs)}${num(counts.files)}${num(counts.decided)}${share(counts.rejected, counts.decided)}  ${share(counts.disputed, counts.decided)}${num(counts.waived)}${num(counts.upheld)}  ${what}`;
}

const HEADER = `  ${"fired".padStart(NUMBER)}${"runs".padStart(NUMBER)}${"files".padStart(NUMBER)}${"decided".padStart(NUMBER)}${"rejected".padStart(NUMBER + 4)}  ${"disputed".padStart(NUMBER + 4)}${"waived".padStart(NUMBER)}${"upheld".padStart(NUMBER)}  skill / check`;
const REASON_INDENT = " ".repeat(HEADER.indexOf("skill / check") + 4);

/** The summary as plain text: a line per skill, a line per check under it, and each check's latest reasons. */
export function formatSummary(summary: Summary): string {
  const scope = summary.since === null ? "" : ` since ${summary.since}`;
  if (summary.days === null)
    return [
      `The findings log has nothing${scope}.`,
      ...(summary.unreadable > 0 ? [unreadableNote(summary.unreadable)] : []),
    ].join("\n");
  const stages = Object.entries(summary.stages)
    .map(([stage, runs]) => `${String(runs)} ${stage}`)
    .join(", ");
  const lines = [
    `Findings${scope}: ${plural(summary.runs, "run")}${stages === "" ? "" : ` (${stages})`} and ${plural(summary.decisions, "decision")}, ${summary.days.first} to ${summary.days.last}.`,
    "fired: the runs (turn end, commit, push) that logged its findings, plus the findings the agent decided after an edit.",
    "files: the files those runs found them in. rejected, disputed: of the findings the agent decided.",
    "waived, upheld: the disputes settled as wrong here or right, by a person or the judge.",
    "",
    HEADER,
  ];
  for (const skill of summary.skills) {
    lines.push(row(skill, skill.skill));
    for (const check of skill.checks) {
      lines.push(row(check, `  ${check.check}${check.name === undefined ? "" : ` ${check.name}`}`));
      for (const reason of check.reasons)
        lines.push(`${REASON_INDENT}${reason.decision === "reject" ? "rejected" : "disputed"} ${reason.time.slice(0, DAY)}: “${reason.reason}”`);
    }
  }
  if (summary.unreadable > 0) lines.push("", unreadableNote(summary.unreadable));
  return lines.join("\n");
}

/** A start date as the summary takes it: `YYYY-MM-DD`, a real day. */
export function isDay(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00.000Z`).toISOString().startsWith(value);
}

/** How the summary is asked for, on the command line and in pi. */
export const FINDINGS_USAGE = "findings [--since=YYYY-MM-DD]";

/** The start date in the summary's arguments: none, `--since=YYYY-MM-DD` or `YYYY-MM-DD`. Undefined when they are not that. */
export function readSince(args: readonly string[]): string | null | undefined {
  const [arg, ...extra] = args;
  if (arg === undefined) return null;
  if (extra.length > 0) return undefined;
  const day = arg.replace(/^--since=/, "");
  return isDay(day) ? day : undefined;
}

/**
 * The summary of the findings log of the checkout holding `cwd`, from the
 * arguments' start date on; or why it cannot be made.
 */
export async function summarizeFindings(cwd: string, args: readonly string[]): Promise<{ text: string } | { error: string }> {
  const since = readSince(args);
  if (since === undefined) return { error: `The start date must be a day, YYYY-MM-DD. Usage: ${FINDINGS_USAGE}` };
  const gitRoot = await findGitRoot(cwd);
  if (gitRoot === null) return { error: `${cwd} is not inside a git repo: there is no findings log for it.` };
  return { text: await summarizeLog(repoHome(gitRoot), since) };
}

/** Reads the findings log in `stateDir` and summarizes it from `since` on. A missing log reads as empty. */
export async function summarizeLog(stateDir: string, since: string | null): Promise<string> {
  let text = "";
  try {
    text = await readFile(join(stateDir, FINDINGS_LOG), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const { records, unreadable } = parseLog(text);
  return formatSummary(summarize(records, since, unreadable));
}
