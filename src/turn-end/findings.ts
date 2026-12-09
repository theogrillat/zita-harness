import { createHash } from "node:crypto";
import type { Layout } from "./layout.ts";
import type { Repo } from "./repo.ts";
import type { Stage } from "./run.ts";
import type { Toolbox, Where } from "./toolbox.ts";
import type { Role } from "../roles.ts";
import type { Settler, Verdict } from "./disputes.ts";

/**
 * What runs again at a gate, besides the turn-end checks: the repo's rules,
 * its mapped lint rules and the type check.
 */
export type CodeSource = "rule" | "lint" | "types";

/** What the agent said when it disputed the problem. */
interface AgentDispute {
  /** The dispute's ID, which `zita disputes waive|uphold` takes. */
  id: string;
  reason: string;
  /** When it was made, ISO 8601. */
  time: string;
}

/** The dispute an agent made on the same problem in a pi session, shown with the finding, in its state. */
export type ShownDispute =
  | (AgentDispute & { state: "open" })
  | (AgentDispute & {
      state: Verdict;
      settledBy: Settler;
      settledAt: string;
      settledReason: string;
    });

/**
 * What a finding is about, which never names its line: the flagged code (the
 * code of the reported node or line), a measured value of a named thing (a
 * file, a function, a feature, a test), or a named whole-repo fact (what a
 * tool names, such as an export, an import or two copies).
 */
export type Subject =
  | { kind: "code"; text: string }
  | { kind: "measure"; name: string; value: number }
  | { kind: "named"; names: readonly string[] };

/** The flagged code as a subject. */
export function flaggedCode(text: string): Subject {
  return { kind: "code", text };
}

/** A measured value of a named thing as a subject. */
export function measured(name: string, value: number): Subject {
  return { kind: "measure", name, value };
}

/** A named whole-repo fact as a subject. */
export function named(...names: readonly string[]): Subject {
  return { kind: "named", names };
}

/**
 * The hash of a subject: the same for the same subject, whatever its line.
 * Flagged code is hashed with its whitespace stripped, so a reindent or a
 * line moved down keeps it. With the check and the file, it is the identity
 * of a finding, which disputes match by.
 */
export function subjectKey(subject: Subject): string {
  const parts = ((): unknown[] => {
    switch (subject.kind) {
      case "code":
        return [subject.kind, subject.text.replaceAll(/\s+/gu, "")];
      case "measure":
        return [subject.kind, subject.name, subject.value];
      case "named":
        return [subject.kind, ...subject.names];
    }
  })();
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

/** A finding's identity: its check, its file (empty when it has none) and its subject's hash. Never its line. */
export interface Identity {
  check: string;
  file: string;
  /** The subject's hash (`subjectKey`). */
  subjectHash: string;
}

/** The identity disputes match by: the one ADR decision 19 has `.zita/baseline.json` match by too. */
export function identityOf(finding: Pick<CheckFinding, "check" | "file" | "subject">): Identity {
  return { check: finding.check, file: finding.file ?? "", subjectHash: subjectKey(finding.subject) };
}

/**
 * A finding's ID: short, and the same for the same identity in every run. A
 * dispute of the finding has the same ID, and `zita baseline --add` takes it.
 */
export function findingId(identity: Identity): string {
  return createHash("sha256")
    .update(JSON.stringify([identity.check, identity.file, identity.subjectHash]))
    .digest("hex")
    .slice(0, 8);
}

/** What a turn-end check reports. A blocking finding sends the agent back to fix or dispute it; a non-blocking one, to accept or reject it until it is decided. */
export interface CheckFinding {
  /** The check ID zita defines, such as "FEA-8". */
  check: string;
  /**
   * Whether it blocks. A check does not decide it: the engine sets it from the
   * repo's `blocking` for the ID (`checkChange`), then from its dispute.
   */
  blocking: boolean;
  /**
   * A note beside the check's real findings, such as a security rule below
   * error level: it never blocks, even when the repo marks the ID blocking.
   * Read by the engine when it sets `blocking`, and dropped there.
   */
  minor?: true;
  message: string;
  /** The skill and section that teach the approach that fixes it: `skill › Section`. */
  fix?: string;
  file?: string;
  line?: number;
  /** What produced it, when it is not a turn-end check. */
  source?: CodeSource;
  /** The rule's id, the lint rule's name, or `type check`. */
  by?: string;
  /** What it is about: with the check and the file, its identity, which never names its line. */
  subject: Subject;
  /** The agent's dispute of this problem, when it made one; its state decides whether the finding blocks. */
  dispute?: ShownDispute;
  /**
   * A judged check's verdict: `new` when the judge gave it in this run, so the
   * agent decides on it; `known` when it was given before and already put to
   * the agent, so it is only recorded.
   */
  judged?: "new" | "known";
}

/**
 * What one check returns: a finding without its check ID, which the runner
 * stamps from the check's `id`, and without `blocking`, which the repo decides.
 */
export type Found = Omit<CheckFinding, "check" | "blocking">;

/** Why a check is off here: the short tag `/zita status` shows, and the whole reason, with what to do. */
export interface Off {
  tag: string;
  reason: string;
}

/** The tag of a check whose tool cannot be found or cannot run here: what a bare reason from `unavailable` means. */
export const TOOL_MISSING = "tool missing";

/** Why a check is off, whichever way `unavailable` said it: a bare reason is a missing tool. */
export function offOf(reason: string | Off): Off {
  return typeof reason === "string" ? { tag: TOOL_MISSING, reason } : reason;
}

/** The stages a check runs at in one repo, when fewer than its own, and why. */
export interface StagesHere {
  stages: readonly Stage[];
  reason: string;
}

/** A check that reads the change and the role map, and returns what it found. */
export interface TurnEndCheck {
  /** The check ID it enforces. It runs only when the repo marks this ID `applied`. */
  id: string;
  /** The roles it cannot work without. When a project maps none of one, the check is off: "role not mapped". */
  roles: readonly Role[];
  /** The stages it runs at; all of them when not set. A check that runs the repo's tests is left out of the commit. */
  stages?: readonly Stage[];
  /**
   * Why it cannot run here; null when it can. A bare reason is a tool that
   * is missing (`TOOL_MISSING`); an `Off` carries its own tag, such as a
   * setting the repo has not made. Asked before it runs: a check that cannot
   * run is off, with this reason.
   */
  unavailable?(where: Where): Promise<string | Off | null>;
  /**
   * The stages it runs at in this repo, when they are fewer than `stages`, and
   * why; null when it runs at all of them. A check left out of a stage here is
   * not off: it simply does not run there.
   */
  stagesHere?(where: Where): Promise<StagesHere | null>;
  /**
   * Where it runs only in part here: the projects it is off in, and the
   * setting each needs; null when it runs in every project. It still runs,
   * and this never blocks: the push and `/zita status` say it.
   */
  offIn?(where: Where): Promise<string | null>;
  /**
   * Work it starts before any other check, done once it has started its
   * processes: the tests, which take longest, start before the checks whose
   * setup holds zita's thread could delay them. A failure here is not
   * reported: the check's own run reports it.
   */
  startsFirst?(repo: Repo, tools: Toolbox): Promise<void>;
  /** Which of its findings are `minor`, in words, when some are: `/zita status` says they never block. */
  minor?: string;
  /** What it found. `tools` runs the programs a tool-backed check needs; the others ignore it. */
  run(repo: Repo, layout: Layout, tools: Toolbox): Found[] | Promise<Found[]>;
}

function location(finding: CheckFinding): string {
  if (finding.file === undefined) return "";
  return finding.line === undefined ? ` (${finding.file})` : ` (${finding.file}:${String(finding.line)})`;
}

/**
 * One line per finding: what is wrong, where, and the approach that fixes it.
 * It leaves out the dispute, so a dispute made after a run does not make the
 * same finding look new.
 */
export function formatFinding(finding: CheckFinding): string {
  const fix = finding.fix === undefined ? "" : ` → ${finding.fix}`;
  return `${finding.check} · ${finding.message}${location(finding)}${fix}`;
}

/** A check that needs only git and the role map: it runs no tool, and answers at once. */
export interface GitCheck extends TurnEndCheck {
  run(repo: Repo, layout: Layout): Found[];
}

/** A check that needs git, the role map and what the repo's stack lists: it runs no tool, and answers at once. */
export interface StackCheck extends TurnEndCheck {
  run(repo: Repo, layout: Layout, where: Pick<Where, "stack" | "roles">): Found[];
}

const DAY = "YYYY-MM-DD".length;

/** How a dispute reads under its finding. */
export function describeDispute(dispute: ShownDispute): string {
  const agent = `disputed by the agent (dispute ${dispute.id}): “${dispute.reason}”.`;
  switch (dispute.state) {
    case "open":
      return `${agent} Open until a person settles it with \`zita disputes waive|uphold ${dispute.id} <reason>\`: it does not stop a commit, it stops the push.`;
    case "waived":
      return `${agent} Waived by the ${dispute.settledBy} on ${dispute.settledAt.slice(0, DAY)}: “${dispute.settledReason}”. A note: it blocks nowhere.`;
    case "upheld":
      return `${agent} Upheld by the ${dispute.settledBy} on ${dispute.settledAt.slice(0, DAY)}: “${dispute.settledReason}”. It blocks until it is fixed, and cannot be disputed again.`;
  }
}


/**
 * A finding as shown to a person: its line and its ID (which `zita baseline
 * --add` takes), then its dispute on the next line when it has one.
 */
export function showFinding(finding: CheckFinding): string {
  const line = `${formatFinding(finding)} [${findingId(identityOf(finding))}]`;
  return finding.dispute === undefined ? line : `${line}\n  ${describeDispute(finding.dispute)}`;
}
