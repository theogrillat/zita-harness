import type { Layout } from "./layout.ts";
import type { Repo } from "./repo.ts";
import type { Stage } from "./run.ts";
import type { Toolbox, Where } from "./toolbox.ts";
import type { Role } from "../roles.ts";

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

/** One line per finding: what is wrong, where, and the approach that fixes it. */
export function formatFinding(finding: CheckFinding): string {
  const fix = finding.fix === undefined ? "" : ` → ${finding.fix}`;
  return `${finding.check} · ${finding.message}${location(finding)}${fix}`;
}

/** A check that needs only git and the role map: it runs no tool, and answers at once. */
export interface GitCheck extends TurnEndCheck {
  run(repo: Repo, layout: Layout): Found[];
}
