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
  /** The run begins: the base commit, why, and its phases in order. */
  | { kind: "begun"; commit: string; why: BaseRunWhy; phases: Phase[] }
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

/**
 * Follows one run's events and gives, for each, what the status line becomes:
 * a line to show, null to clear it, undefined to leave it as it is. The line
 * says what the run checks and why, the phase's number among them all, and
 * the latest step still running in it, else the phase itself: `zita: first check of base abc1234,
 * may take minutes · step 3/5: the code scans`.
 */
export function baseRunStatus(): (event: BaseRunEvent) => string | null | undefined {
  let begun: Extract<BaseRunEvent, { kind: "begun" }> | null = null;
  let phase: Phase | null = null;
  // The steps of the phase still running, in the order they started.
  let running: string[] = [];
  // The line shown now: a line that would not change is not given again.
  let shown: string | undefined;
  const changed = (next: string | undefined) => {
    if (next === shown) return undefined;
    shown = next;
    return next;
  };
  const line = (): string | undefined => {
    if (begun === null || phase === null) return undefined;
    const number = begun.phases.indexOf(phase) + 1;
    const head = `zita: ${describeBaseRun(begun.commit, begun.why)} · step ${String(number)}/${String(begun.phases.length)}: `;
    return head + cut(running.at(-1) ?? phase, MAX_STATUS_LENGTH - head.length);
  };
  return (event) => {
    switch (event.kind) {
      case "begun":
        begun = { ...event, phases: [...event.phases] };
        return undefined;
      case "phase":
        // A phase the run did not list is counted after the others, never dropped.
        if (begun !== null && !begun.phases.includes(event.phase)) begun.phases.push(event.phase);
        phase = event.phase;
        running = [];
        return changed(line());
      case "step": {
        const { step, kind } = event.event;
        if (kind === "running") return undefined;
        running = kind === "started" ? [...running, step] : running.filter((name) => name !== step);
        return changed(line());
      }
      case "ended": {
        const wasShown = shown !== undefined;
        begun = null;
        phase = null;
        running = [];
        shown = undefined;
        return wasShown ? null : undefined;
      }
    }
  };
}
