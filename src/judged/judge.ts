/**
 * The judged checks: a script finds the candidates, and a model answers one
 * question about each.
 *
 * A judged finding does not block by default: the agent accepts or rejects
 * it, and a rejection stands. Each question is asked once. Its verdict is kept
 * on the machine and reused until the code in the question changes, so the
 * agent decides on a verdict once, and later runs only record it. A run asks
 * at most `judged-questions-max` (a threshold). A judge that cannot answer is reported and never
 * blocks.
 */
import { createHash } from "node:crypto";
import type { Code } from "../code-scans/code.ts";
import type { CheckFinding, Subject } from "../turn-end/findings.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Role } from "../roles.ts";
import type { Thresholds } from "../thresholds.ts";

/** One yes-or-no question about a piece of code. */
export interface Question {
  criterion: string;
  evidence: string;
  /**
   * The skill sections, as `skill › Section`, the judge picks the fix from.
   * Given by a check whose findings are about different things.
   */
  sections?: readonly string[];
}

export interface Verdict {
  violation: boolean;
  /** One or two sentences naming the code involved. */
  reason: string;
  /** The section from the question's list that tells how to fix it. */
  fix?: string;
}

/**
 * A model that answers one question at a time. It is an outside service: it
 * costs money, takes seconds and can be down, so the checks reach it through
 * this and a test hands them a scripted one.
 */
export interface Judge {
  ask(question: Question): Promise<Verdict>;
}

/** The verdicts already given, by question, so a question is asked only once. */
export interface Judgements {
  get(key: string): Verdict | null;
  set(key: string, verdict: Verdict): void;
}

/** Something a script found that only a judge can call a violation. */
export interface Candidate extends Question {
  /** What the script found, in one clause, before the judge's reason. */
  summary: string;
  file: string;
  line?: number;
  /** What it is about, which never names its line: with the check and the file, the finding's identity. */
  subject: Subject;
  /** Where the fix is, when the judge was given no sections or picked none of them. */
  fix: string;
}

/** A check whose candidates a script finds and a judge decides. */
export interface JudgedCheck {
  /** The check ID it enforces. It runs only when the repo marks this ID `applied`. */
  id: string;
  /** The roles it cannot work without. When a project maps none of one, the check is off: "role not mapped". */
  roles: readonly Role[];
  /** `limits` are the numbers the script judges by. */
  candidates(code: Code, repo: Repo, limits: Thresholds): Candidate[];
}

/** The judge and the verdicts it gave before. */
export interface Court {
  judge: Judge;
  judgements: Judgements;
}

/** Candidates left for a later run, by check and why. */
export interface Unjudged {
  check: string;
  candidates: number;
  reason: string;
}

/** What judging one run's candidates gave. */
export interface Judged {
  findings: CheckFinding[];
  /** How many questions were put to the judge. */
  asked: number;
  unjudged: Unjudged[];
}

/** A candidate with the check that found it. */
export interface CheckedCandidate extends Candidate {
  check: string;
}

/** The question as one value: the check, the criterion and the code. The same question is the same key. */
export function keyOf(candidate: CheckedCandidate): string {
  return createHash("sha256")
    .update(JSON.stringify([candidate.check, candidate.criterion, candidate.evidence, candidate.sections ?? []]))
    .digest("hex");
}

/** The judge's section when it is one it was offered; otherwise the check's own. */
function fixOf(candidate: Candidate, verdict: Verdict): string {
  return verdict.fix !== undefined && candidate.sections?.includes(verdict.fix) === true ? verdict.fix : candidate.fix;
}

/**
 * A violation as a finding. `fresh` when the judge gave the verdict in this
 * run: the agent decides on it. A verdict given before was already put to the
 * agent, so it is only recorded.
 */
function findingOf(candidate: CheckedCandidate, verdict: Verdict, fresh: boolean): CheckFinding {
  return {
    check: candidate.check,
    blocking: false,
    message: `${candidate.summary}. ${verdict.reason}`,
    file: candidate.file,
    subject: candidate.subject,
    ...(candidate.line === undefined ? {} : { line: candidate.line }),
    fix: fixOf(candidate, verdict),
    judged: fresh ? "new" : "known",
  };
}

/** What went wrong, from anything thrown. */
export const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Counts the candidates left for later, by check and reason. */
function unjudgedOf(left: readonly { candidate: CheckedCandidate; reason: string }[]): Unjudged[] {
  const groups = new Map<string, Unjudged>();
  for (const { candidate, reason } of left) {
    const key = JSON.stringify([candidate.check, reason]);
    const group = groups.get(key) ?? { check: candidate.check, candidates: 0, reason };
    group.candidates += 1;
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * Puts each candidate to the judge, once per question. A question answered
 * before is not asked again: its verdict is reused. At most `limit` new
 * questions are asked, side by side; the others wait for a later run. A
 * question the judge fails to answer is left for later too, with the reason.
 */
export async function judgeCandidates(candidates: readonly CheckedCandidate[], court: Court, limit: number): Promise<Judged> {
  const keyed = candidates.map((candidate) => ({ candidate, key: keyOf(candidate) }));
  const unasked = new Map<string, CheckedCandidate>();
  for (const { candidate, key } of keyed) if (court.judgements.get(key) === null && !unasked.has(key)) unasked.set(key, candidate);
  const asking = [...unasked].slice(0, limit);
  const answers = new Map<string, Verdict | { failed: string }>();
  const ask = async (key: string, candidate: CheckedCandidate): Promise<void> => {
    try {
      const verdict = await court.judge.ask(candidate);
      court.judgements.set(key, verdict);
      answers.set(key, verdict);
    } catch (error) {
      answers.set(key, { failed: `the judge could not answer: ${reasonOf(error)}` });
    }
  };
  await Promise.all(asking.map(([key, candidate]) => ask(key, candidate)));

  const findings: CheckFinding[] = [];
  const left: { candidate: CheckedCandidate; reason: string }[] = [];
  for (const { candidate, key } of keyed) {
    const answer = answers.get(key);
    if (answer !== undefined && "failed" in answer) {
      left.push({ candidate, reason: answer.failed });
      continue;
    }
    const verdict = answer ?? court.judgements.get(key);
    if (verdict === null) {
      left.push({ candidate, reason: `a run asks at most ${String(limit)} questions` });
      continue;
    }
    if (verdict.violation) findings.push(findingOf(candidate, verdict, answer !== undefined));
  }
  return { findings, asked: asking.length, unjudged: unjudgedOf(left) };
}

/** How the candidates left for later read, for the developer. */
export function describeUnjudged(unjudged: readonly Unjudged[]): string {
  return unjudged
    .map(({ check, candidates, reason }) => `${check}: ${String(candidates)} candidate${candidates === 1 ? "" : "s"} not judged, because ${reason}`)
    .join("\n");
}
