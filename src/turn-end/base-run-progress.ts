/**
 * What the run on the base commit says while it works, so a developer can
 * tell that zita is busy, on what, and why. The run tells plain events, which
 * a status line in pi, or stderr outside it, shows.
 */
import { describeProgress, type Phase, type ProgressEvent } from "../progress.ts";

/** Why the run on the base commit runs: nothing is kept for that commit, or what is kept was found with other definitions. */
export type BaseRunWhy = "first" | "changed";

/** One thing the run on the base commit says. Plain data, so it can cross a thread or a process. */
export type BaseRunEvent =
  /** The run begins: the base commit, why, and its phases in order, as the working tree's `.zita/` foretells them. */
  | { kind: "begun"; commit: string; why: BaseRunWhy; phases: Phase[] }
  /** The phases in order, as the copy of the base commit says they run: they replace the ones foretold. */
  | { kind: "planned"; phases: Phase[] }
  /** The run moves on to one of its phases. */
  | { kind: "phase"; phase: Phase }
  /** A step inside the phase, as `zita baseline` says it. */
  | { kind: "step"; event: ProgressEvent }
  /** The run is over: it ended, failed or threw. */
  | { kind: "ended" };

/** How many characters of a commit are shown. */
const SHORT_COMMIT = 7;

/** The longest status line: a footer narrower than this cuts the end, which is the step's name, never its number. */
export const MAX_STATUS_LENGTH = 120;

/** What the run checks and why, as a person reads it. */
export function describeBaseRun(commit: string, why: BaseRunWhy): string {
  const base = commit.slice(0, SHORT_COMMIT);
  return why === "first" ? `first check of base ${base}, may take minutes` : `checks changed, rechecking base ${base}, may take minutes`;
}

/**
 * A run's events as lines, as `zita baseline` prints its own on stderr: what
 * the run checks and why when it begins, then each step as it starts and
 * ends, each after `prefix`. Null for an event that prints nothing.
 */
export function describeBaseRunEvent(prefix: string, event: BaseRunEvent): string | null {
  if (event.kind === "begun") return `${prefix}: ${describeBaseRun(event.commit, event.why)}`;
  if (event.kind === "step") return `${prefix}: ${describeProgress(event.event)}`;
  return null;
}

/** `text` cut to `length` characters, with an ellipsis when it was cut. */
function cut(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, Math.max(0, length - 1))}…`;
}

/** What the status line becomes after an event: a line shown, the line cleared, or nothing new. */
export type StatusChange = { kind: "show"; line: string } | { kind: "clear" } | { kind: "same" };

/** What the status line follows of a run that has begun. */
interface Shown {
  commit: string;
  why: BaseRunWhy;
  phases: Phase[];
  /** The phase running, or null before the first. */
  phase: Phase | null;
  /** The steps of the phase still running, in the order they started. */
  running: string[];
  /** The line shown now, or null when none is: a line that would not change is not given again. */
  line: string | null;
}

/** The line for `run`, or null before its first phase. */
function lineOf(run: Shown): string | null {
  if (run.phase === null) return null;
  const number = run.phases.indexOf(run.phase) + 1;
  const head = `zita: ${describeBaseRun(run.commit, run.why)} · step ${String(number)}/${String(run.phases.length)}: `;
  return head + cut(run.running.at(-1) ?? run.phase, MAX_STATUS_LENGTH - head.length);
}

/**
 * Follows one run's events and gives, for each, what the status line
 * becomes. The line says what the run checks and why, the phase's number
 * among them all, and the latest step still running in it, else the phase
 * itself: `zita: first check of base abc1234, may take minutes · step 3/5:
 * the code scans`.
 */
export function baseRunStatus(): (event: BaseRunEvent) => StatusChange {
  let run: Shown | null = null;
  const same: StatusChange = { kind: "same" };
  const shown = (current: Shown): StatusChange => {
    const line = lineOf(current);
    if (line === null || line === current.line) return same;
    current.line = line;
    return { kind: "show", line };
  };
  return (event) => {
    if (event.kind === "begun") {
      run = { commit: event.commit, why: event.why, phases: [...event.phases], phase: null, running: [], line: null };
      return same;
    }
    if (run === null) return same;
    switch (event.kind) {
      case "planned":
        run.phases = [...event.phases];
        // A phase running now that the plan leaves out is still counted.
        if (run.phase !== null && !run.phases.includes(run.phase)) run.phases.push(run.phase);
        return shown(run);
      case "phase":
        // A phase the run did not list is counted after the others, never dropped.
        if (!run.phases.includes(event.phase)) run.phases.push(event.phase);
        run.phase = event.phase;
        run.running = [];
        return shown(run);
      case "step": {
        const { step, kind } = event.event;
        if (kind === "running") return same;
        run.running = kind === "started" ? [...run.running, step] : run.running.filter((name) => name !== step);
        return shown(run);
      }
      case "ended": {
        const wasShown = run.line !== null;
        run = null;
        return wasShown ? { kind: "clear" } : same;
      }
    }
  };
}
