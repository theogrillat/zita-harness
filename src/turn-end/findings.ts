import type { Layout } from "./layout.ts";
import type { Repo } from "./repo.ts";
import type { Stage } from "./run.ts";
import type { Toolbox, Where } from "./toolbox.ts";
import type { Role } from "../roles.ts";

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
      state: "upheld" | "waived";
      settledBy: "person" | "judge";
      settledAt: string;
      settledReason: string;
    });

/** What a turn-end check reports. A blocking finding sends the agent back; a non-blocking one is recorded. */
export interface CheckFinding {
  /** The check ID zita defines, such as "FEA-8". */
  check: string;
  blocking: boolean;
  message: string;
  /** The skill and section that teach the approach that fixes it: `skill › Section`. */
  fix?: string;
  file?: string;
  line?: number;
  /** What produced it, when it is not a turn-end check. */
  source?: CodeSource;
  /** The rule's id, the lint rule's name, or `type check`. */
  by?: string;
  /** The flagged code, from the first line of the match. */
  quote?: string;
  /** The agent's dispute of this problem, when it made one; its state decides whether the finding blocks. */
  dispute?: ShownDispute;
  /**
   * A judged check's verdict: `new` when the judge gave it in this run, so the
   * agent decides on it; `known` when it was given before and already put to
   * the agent, so it is only recorded.
   */
  judged?: "new" | "known";
}

/** What one check returns: a finding without its check ID, which the runner stamps from the check's `id`. */
export type Found = Omit<CheckFinding, "check">;

/** A check that reads the change and the role map, and returns what it found. */
export interface TurnEndCheck {
  /** The check ID it enforces. It runs only when the repo marks this ID `applied`. */
  id: string;
  /** The roles it cannot work without. When a project maps none of one, the check is off: "role not mapped". */
  roles: readonly Role[];
  /** The stages it runs at; all of them when not set. A check that runs the repo's tests is left out of the commit. */
  stages?: readonly Stage[];
  /**
   * Why it cannot run here, such as a tool that is missing; null when it can.
   * Asked before it runs: a check that cannot run is off, with this reason.
   */
  unavailable?(where: Where): Promise<string | null>;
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

/** Whether a finding's dispute keeps it from the agent: open or waived. An upheld one goes back to it. */
export function heldForPerson(finding: CheckFinding): boolean {
  return finding.dispute !== undefined && finding.dispute.state !== "upheld";
}

/** A finding as shown to a person: its line, then its dispute on the next line when it has one. */
export function showFinding(finding: CheckFinding): string {
  const line = formatFinding(finding);
  return finding.dispute === undefined ? line : `${line}\n  ${describeDispute(finding.dispute)}`;
}
