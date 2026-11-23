import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { CheckFinding } from "./findings.ts";
import type { CheckRun } from "./run.ts";

/** The findings log's name inside zita's folder for one checkout. */
export const FINDINGS_LOG = "findings.jsonl";

/** How a turn-end run ended for the agent. */
export type RunOutcome = "clean" | "sent-back" | "left-standing" | "recorded";

export interface LoggedRun {
  size: { files: number; lines: number };
  run: CheckRun;
  outcome: RunOutcome;
}

/**
 * Appends one run to the findings log in `dir`: a line for the run, so rates
 * can be computed, then a line per finding. Lives on the machine, never in the
 * repo.
 */
export async function logRun(dir: string, entry: LoggedRun, time = new Date()): Promise<void> {
  const stamp = time.toISOString();
  const findings = entry.run.findings;
  const records = [
    {
      type: "run",
      time: stamp,
      stage: "turn-end",
      ...entry.size,
      outcome: entry.outcome,
      ran: entry.run.ran,
      roleNotMapped: entry.run.roleNotMapped,
      findings: findings.length,
    },
    ...findings.map((finding: CheckFinding) => ({ type: "finding", time: stamp, stage: "turn-end", ...finding })),
  ];
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, FINDINGS_LOG), records.map((record) => `${JSON.stringify(record)}\n`).join(""));
}
