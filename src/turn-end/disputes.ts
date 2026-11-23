/**
 * The disputes an agent made, kept on the machine so that every gate can show
 * them: the turn end, and the commit and push hooks, which run outside pi.
 *
 * A dispute is written when the agent makes it, in zita's folder for the
 * checkout (`disputes.jsonl`), never in the repo. A gate matches a finding to
 * a dispute by what produced it, its check ID, its file and the flagged code
 * (or, for a turn-end check, its message): not by its line, which moves. A
 * match shows the dispute under the finding; it clears nothing, the finding
 * still blocks. A record whose check ran again and found nothing like it is
 * dropped, so the file only holds disputes still standing.
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { CheckFinding } from "./findings.ts";
import { CHECK_FAILED, type CheckRun } from "./run.ts";

/** The disputes file's name inside zita's folder for one checkout. */
export const DISPUTES_FILE = "disputes.jsonl";

const DisputeSchema = z.object({
  time: z.string(),
  /** What produced the finding: a rule, lint, the type check, or a turn-end check. */
  source: z.enum(["rule", "lint", "types", "turn-end"]),
  check: z.string(),
  /** Relative to the folder holding `.zita/`; empty for a finding with no file. */
  file: z.string(),
  /** The flagged code, or the message of a turn-end check's finding. */
  text: z.string(),
  title: z.string(),
  reason: z.string(),
});
export type Dispute = z.infer<typeof DisputeSchema>;

/** What makes a dispute and a finding the same problem. */
export type DisputeKey = Pick<Dispute, "source" | "check" | "file" | "text">;

/** The key of a gate's finding. */
export function keyOf(finding: CheckFinding): DisputeKey {
  return { source: finding.source ?? "turn-end", check: finding.check, file: finding.file ?? "", text: (finding.quote ?? finding.message).trim() };
}

function sameKey(left: DisputeKey, right: DisputeKey): boolean {
  return left.source === right.source && left.check === right.check && left.file === right.file && left.text.trim() === right.text.trim();
}

/** Every dispute in `dir`, oldest first. A line that cannot be read is skipped. */
export async function readDisputes(dir: string): Promise<Dispute[]> {
  let text: string;
  try {
    text = await readFile(join(dir, DISPUTES_FILE), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      const parsed = DisputeSchema.safeParse(JSON.parse(line));
      return parsed.success ? [parsed.data] : [];
    } catch {
      return [];
    }
  });
}

/** Writes one dispute as the agent makes it. */
export async function recordDispute(dir: string, dispute: Omit<Dispute, "time">, time = new Date()): Promise<void> {
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, DISPUTES_FILE), `${JSON.stringify({ time: time.toISOString(), ...dispute })}\n`);
}

/**
 * Shows each finding of `run` with the latest dispute of the same problem, and
 * drops from `dir` the disputes whose check ran here and found nothing like
 * them. A check that failed to run drops nothing.
 */
export async function withDisputes(dir: string, run: CheckRun): Promise<CheckRun> {
  const disputes = await readDisputes(dir);
  if (disputes.length === 0) return run;
  const findings = run.findings.map((finding) => {
    const key = keyOf(finding);
    const latest = disputes.findLast((dispute) => sameKey(dispute, key));
    return latest === undefined ? finding : { ...finding, dispute: { reason: latest.reason, time: latest.time } };
  });
  const failed = new Set(run.findings.filter((finding) => finding.message.startsWith(CHECK_FAILED)).map((finding) => finding.check));
  const standing = disputes.filter(
    (dispute) => !run.ran.includes(dispute.check) || failed.has(dispute.check) || run.findings.some((finding) => sameKey(dispute, keyOf(finding))),
  );
  if (standing.length < disputes.length)
    await writeFile(join(dir, DISPUTES_FILE), standing.map((dispute) => `${JSON.stringify(dispute)}\n`).join(""));
  return { ...run, findings };
}
