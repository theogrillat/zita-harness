/**
 * The disputes an agent made, kept on the machine so that every gate can read
 * them: the turn end, and the commit and push hooks, which run outside pi.
 *
 * A dispute is written when the agent makes it, in zita's folder for the
 * checkout (`disputes.jsonl`), never in the repo. A gate matches a finding to
 * a dispute by the finding's identity: its check ID, its file and the hash of
 * its subject (`subjectKey`), not by its line, which moves.
 *
 * A dispute is open until it is settled: upheld (the finding is right, fix it)
 * or waived (the finding is wrong here). A person settles it with
 * `zita disputes`; the judge settles the ones it may at turn end
 * (`judged/dispute-judge.ts`), and a person can reverse its verdict. The gates treat each state as follows:
 *
 * - waived: a note everywhere, never put to the agent again;
 * - upheld: blocks everywhere, and cannot be disputed again;
 * - open: not put to the agent again at turn end, a note at commit, and it
 *   stops the push.
 *
 * A record whose check ran again and found nothing like it is dropped, so the
 * file only holds disputes still standing.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { findingId, flaggedCode, identityOf, subjectKey, type CheckFinding, type Identity, type ShownDispute } from "./findings.ts";
import { logSettlement } from "./log.ts";
import type { Provenance } from "./provenance.ts";
import { CHECK_FAILED, type CheckRun, type Stage } from "./run.ts";

/** The disputes file's name inside zita's folder for one checkout. */
export const DISPUTES_FILE = "disputes.jsonl";

/** Who settled a dispute: a person, with `zita disputes`, or the judge at turn end. */
export const SETTLERS = ["person", "judge"] as const;
export type Settler = (typeof SETTLERS)[number];
/** How a dispute is settled: the finding is right (`upheld`) or wrong here (`waived`). */
export const VERDICTS = ["upheld", "waived"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const KeySchema = z.object({
  /** What produced the finding: a rule, lint, the type check, or a turn-end check. Shown; not matched on. */
  source: z.enum(["rule", "lint", "types", "turn-end"]),
  check: z.string(),
  /** Relative to the folder holding `.zita/`; empty for a finding with no file. */
  file: z.string(),
  /** The hash of the finding's subject (`subjectKey`). */
  subjectHash: z.string(),
  /** The flagged code, or the message of a finding whose subject is not code: shown to a person, not matched on. */
  text: z.string(),
});
/** A line written before findings had a subject: its text was the flagged code, which it is read as. */
const withSubject = (value: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> =>
  "subjectHash" in value || typeof value["text"] !== "string" ? value : { ...value, subjectHash: subjectKey(flaggedCode(value["text"])) };
const AgentSchema = KeySchema.extend({
  /** When the agent disputed it, ISO 8601. */
  time: z.string(),
  title: z.string(),
  /** The agent's reason. */
  reason: z.string(),
});
const OpenSchema = AgentSchema.extend({ state: z.literal("open") });
const SettledSchema = AgentSchema.extend({
  state: z.enum(VERDICTS),
  settledBy: z.enum(SETTLERS),
  settledAt: z.string(),
  /** The settler's reason. */
  settledReason: z.string(),
});
/** A line of the file. A line written before disputes had a state reads as open. */
const DisputeSchema = z.preprocess(
  (value) => {
    if (typeof value !== "object" || value === null) return value;
    const keyed = withSubject(value as Readonly<Record<string, unknown>>);
    return "state" in keyed ? keyed : { ...keyed, state: "open" };
  },
  z.discriminatedUnion("state", [OpenSchema, SettledSchema]),
);
export type Dispute = z.infer<typeof DisputeSchema>;
export type DisputeState = Dispute["state"];

/** What makes a dispute and a finding the same problem: the check, the file and the subject's hash; the rest is shown. */
export type DisputeKey = z.infer<typeof KeySchema>;

/** The key of a gate's finding: its identity, and what a person is shown of it. */
export function keyOf(finding: CheckFinding): DisputeKey {
  return {
    source: finding.source ?? "turn-end",
    ...identityOf(finding),
    text: (finding.subject.kind === "code" ? finding.subject.text : finding.message).trim(),
  };
}

/** Whether two findings or disputes are the same problem: the same check, file and subject. */
export function sameKey(left: Identity, right: Identity): boolean {
  return left.check === right.check && left.file === right.file && left.subjectHash === right.subjectHash;
}

/** A dispute's ID: its finding's ID, the same for the same problem in every run. */
export function disputeId(key: Identity): string {
  return findingId(key);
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

/** Replaces the file in one step, through a temporary file renamed over it, so no reader sees it half written. */
async function writeDisputes(dir: string, disputes: readonly Dispute[]): Promise<void> {
  await mkdir(dir, { recursive: true });
  const temporary = join(dir, `${DISPUTES_FILE}.${String(process.pid)}.${randomUUID()}`);
  await writeFile(temporary, disputes.map((dispute) => `${JSON.stringify(dispute)}\n`).join(""));
  await rename(temporary, join(dir, DISPUTES_FILE));
}

/** The last change of each folder's file still under way: the next one waits for it. */
const changing = new Map<string, Promise<unknown>>();

/**
 * Runs `change` once every earlier change of `dir`'s file is over. A change
 * reads the file and writes it whole, so two at once would each write over
 * the other: an agent that disputes many findings in one step makes them at once.
 */
function oneAtATime<Result>(dir: string, change: () => Promise<Result>): Promise<Result> {
  const before = changing.get(dir) ?? Promise.resolve();
  const result = before.then(change, change);
  const settled = result.catch(() => undefined);
  changing.set(dir, settled);
  void settled.then(() => {
    if (changing.get(dir) === settled) changing.delete(dir);
  });
  return result;
}

/** The dispute of the same problem as `key`, or undefined. The latest wins, should an older file hold two. */
export function disputeOf(disputes: readonly Dispute[], key: Identity): Dispute | undefined {
  return disputes.findLast((dispute) => sameKey(dispute, key));
}

/**
 * Writes one dispute as the agent makes it: open, in place of any earlier
 * dispute of the same problem, so each problem has one.
 */
export function recordDispute(dir: string, dispute: Omit<Dispute, "time" | "state" | "settledBy" | "settledAt" | "settledReason">, time = new Date()): Promise<void> {
  return oneAtATime(dir, async () => {
    const others = (await readDisputes(dir)).filter((known) => !sameKey(known, dispute));
    await writeDisputes(dir, [...others, { time: time.toISOString(), ...dispute, state: "open" }]);
  });
}

/**
 * Why a dispute could not be settled: no such dispute, no reason, or, for a
 * settlement made only on an open dispute, one that was settled or disputed
 * again since it was read.
 */
export type SettleProblem = { kind: "unknown"; id: string } | { kind: "no-reason" } | { kind: "changed"; id: string };

/**
 * Settles the dispute `id` in `dir`: upheld or waived, by `settledBy`, with
 * its reason. Any dispute can be settled again, so a person can reverse a
 * judge's verdict. With `openSince`, it settles only a dispute still open and
 * made at that time: the judge, which asks a model in between, never
 * overwrites a person's settlement or a dispute the agent made again. The
 * settlement also goes to the findings log, from `provenance`.
 */
export function settleDispute(
  dir: string,
  id: string,
  settlement: { verdict: Verdict; by: Settler; reason: string; openSince?: string },
  provenance: Provenance,
  time = new Date(),
): Promise<{ settled: Dispute } | { problem: SettleProblem }> {
  return oneAtATime(dir, () => settleNow(dir, id, settlement, provenance, time));
}

async function settleNow(
  dir: string,
  id: string,
  settlement: { verdict: Verdict; by: Settler; reason: string; openSince?: string },
  provenance: Provenance,
  time: Date,
): Promise<{ settled: Dispute } | { problem: SettleProblem }> {
  const reason = settlement.reason.trim();
  if (reason === "") return { problem: { kind: "no-reason" } };
  const disputes = await readDisputes(dir);
  const index = disputes.findIndex((dispute) => disputeId(dispute) === id);
  const dispute = disputes[index];
  if (dispute === undefined) return { problem: { kind: "unknown", id } };
  if (settlement.openSince !== undefined && (dispute.state !== "open" || dispute.time !== settlement.openSince)) return { problem: { kind: "changed", id } };
  // The agent's part, without any earlier settlement.
  const settled: Dispute = {
    ...AgentSchema.parse(dispute),
    state: settlement.verdict,
    settledBy: settlement.by,
    settledAt: time.toISOString(),
    settledReason: reason,
  };
  await writeDisputes(dir, disputes.with(index, settled));
  await logSettlement(dir, provenance, { id, check: dispute.check, state: settlement.verdict, settledBy: settlement.by, reason, title: dispute.title, ...(dispute.file === "" ? {} : { file: dispute.file }) }, time);
  return { settled };
}

/** How a dispute shows under its finding. */
export function shownDispute(dispute: Dispute): ShownDispute {
  const agent = { id: disputeId(dispute), reason: dispute.reason, time: dispute.time };
  return dispute.state === "open"
    ? { ...agent, state: "open" }
    : { ...agent, state: dispute.state, settledBy: dispute.settledBy, settledAt: dispute.settledAt, settledReason: dispute.settledReason };
}

/**
 * Whether a finding with a dispute in `state` is put to the agent: after an
 * edit, unless a person waived it; at turn end, only when it was upheld (an
 * open one waits for a person and does not send the agent back again).
 */
export function putToAgent(state: DisputeState, when: "edit" | "turn-end"): boolean {
  switch (state) {
    case "upheld":
      return true;
    case "waived":
      return false;
    case "open":
      return when === "edit";
  }
}

/** Whether a finding with this dispute blocks at `stage`. */
function blocksWith(state: DisputeState, stage: Stage, blocking: boolean): boolean {
  switch (state) {
    case "waived":
      return false;
    case "upheld":
      return true;
    case "open":
      return stage === "push" && blocking;
  }
}

/** The finding with its dispute shown under it, blocking at `stage` as the dispute's state says. */
export function withDispute(finding: CheckFinding, dispute: Dispute, stage: Stage): CheckFinding {
  return { ...finding, blocking: blocksWith(dispute.state, stage, finding.blocking), dispute: shownDispute(dispute) };
}

/**
 * Shows each finding of `run` with the dispute of the same problem, and
 * whether it blocks at `stage` given that dispute's state. Drops from `dir`
 * the disputes whose check ran here and found nothing like them. A check that
 * failed to run, or did not run, drops nothing.
 */
export function withDisputes(dir: string, run: CheckRun, stage: Stage): Promise<CheckRun> {
  return oneAtATime(dir, () => withDisputesNow(dir, run, stage));
}

async function withDisputesNow(dir: string, run: CheckRun, stage: Stage): Promise<CheckRun> {
  const disputes = await readDisputes(dir);
  if (disputes.length === 0) return run;
  const findings = run.findings.map((finding) => {
    const dispute = disputeOf(disputes, keyOf(finding));
    return dispute === undefined ? finding : withDispute(finding, dispute, stage);
  });
  const failed = new Set(run.findings.filter((finding) => finding.message.startsWith(CHECK_FAILED)).map((finding) => finding.check));
  const standing = disputes.filter(
    (dispute) => !run.ran.includes(dispute.check) || failed.has(dispute.check) || run.findings.some((finding) => sameKey(dispute, keyOf(finding))),
  );
  if (standing.length < disputes.length) await writeDisputes(dir, standing);
  return { ...run, findings };
}
