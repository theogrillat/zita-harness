import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Settler, Verdict } from "./disputes.ts";
import type { CheckFinding, CodeSource } from "./findings.ts";
import type { Provenance } from "./provenance.ts";
import { loggedBaseline } from "./ratchet.ts";
import type { CheckRun, Stage } from "./run.ts";

/** The findings log's name inside zita's folder for one checkout. */
export const FINDINGS_LOG = "findings.jsonl";

/**
 * How a run ended. At turn end, for the agent: `sent-back` or `left-standing`.
 * Older logs also hold `blocked`, a commit or push a git hook stopped: the
 * report still reads it, and zita no longer writes it.
 */
export type RunOutcome = "clean" | "sent-back" | "left-standing" | "recorded";

export interface LoggedRun {
  stage: Stage;
  size: { files: number; lines: number };
  run: CheckRun;
  outcome: RunOutcome;
}

/** Where a decided finding was raised: after an edit, or by the turn-end checks. */
export type DecisionStage = "edit" | "turn-end";

/** What produced a decided finding. */
export type DecisionSource = "reviewer" | CodeSource | "turn-end";

/** The agent's decision on one finding, as the findings log keeps it. */
export interface LoggedDecision {
  stage: DecisionStage;
  /** The check ID the finding belongs to; null for a reviewer's finding whose title names none of the IDs it covers. */
  check: string | null;
  /** Absent when it is no longer known, such as after `.zita/` changed between the finding and the decision. */
  source?: DecisionSource | undefined;
  /** The reviewer's name, the rule's id, the lint rule's name or `type check`, when known. */
  by?: string | undefined;
  blocking: boolean;
  decision: "accept" | "reject" | "dispute";
  reason: string;
  title: string;
  file?: string | undefined;
  line?: number | undefined;
}

/**
 * Appends the agent's decision on one finding to the findings log in `dir`, so
 * the summary can count rejections and disputes per check, with their reasons.
 * Like every line, it says where it comes from (`provenance`).
 */
export async function logDecision(dir: string, provenance: Provenance, entry: LoggedDecision, time = new Date()): Promise<void> {
  const record = { type: "decision", time: time.toISOString(), ...provenance, ...entry };
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, FINDINGS_LOG), `${JSON.stringify(record)}\n`);
}

/** A person's or the judge's settlement of one dispute, as the findings log keeps it. */
export interface LoggedSettlement {
  /** The dispute's ID. */
  id: string;
  check: string;
  state: Verdict;
  settledBy: Settler;
  /** The settler's reason. */
  reason: string;
  title: string;
  /** Absent for a finding with no file. */
  file?: string | undefined;
}

/** Appends a dispute's settlement to the findings log in `dir`, so the summary can count waived and upheld per check. */
export async function logSettlement(dir: string, provenance: Provenance, entry: LoggedSettlement, time = new Date()): Promise<void> {
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, FINDINGS_LOG), `${JSON.stringify({ type: "settlement", time: time.toISOString(), ...provenance, ...entry })}\n`);
}

/**
 * Appends one run to the findings log in `dir`: a line for the run, so rates
 * can be computed, then a line per finding. The run's line says what the
 * baseline did: per check, how many findings are old, new and drift. Old
 * findings, drift and the findings of a stale or unrecorded check get no line
 * of their own. Every line says where it comes from (`provenance`), read once for
 * the run. Lives on the machine, never in the repo.
 */
export async function logRun(dir: string, provenance: Provenance, entry: LoggedRun, time = new Date()): Promise<void> {
  const stamp = time.toISOString();
  const findings = entry.run.findings;
  const records = [
    {
      type: "run",
      time: stamp,
      ...provenance,
      stage: entry.stage,
      ...entry.size,
      outcome: entry.outcome,
      ran: entry.run.ran,
      roleNotMapped: entry.run.roleNotMapped,
      unavailable: entry.run.unavailable,
      ...(entry.run.notTypeScript === undefined ? {} : { notTypeScript: entry.run.notTypeScript }),
      ...(entry.run.notReadInPython === undefined ? {} : { notReadInPython: entry.run.notReadInPython }),
      ...(entry.run.unjudged === undefined || entry.run.unjudged.length === 0 ? {} : { unjudged: entry.run.unjudged }),
      ...(entry.run.baseline === undefined ? {} : { baseline: loggedBaseline(entry.run.baseline) }),
      findings: findings.length,
    },
    ...findings.map((finding: CheckFinding) => ({ type: "finding", time: stamp, ...provenance, stage: entry.stage, ...finding })),
  ];
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, FINDINGS_LOG), records.map((record) => `${JSON.stringify(record)}\n`).join(""));
}
