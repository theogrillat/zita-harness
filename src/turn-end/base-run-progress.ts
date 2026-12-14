/**
 * What the run on the base commit says while it works, so a developer can
 * tell that zita is busy, on what, and why. The run tells plain events, which
 * a status line in pi, or stderr outside it, shows.
 */
import { describeDuration, describeProgress, type Phase, type ProgressEvent } from "../progress.ts";
import { describeQueued } from "../run-slots.ts";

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
  /** Another session runs it on the same base commit: this one waits, then reads what it kept. */
  | { kind: "waiting"; commit: string }
  /** Every run slot on the host is held: the run waits in the queue, at `position` (1: next), before its process starts. Told again when the position changes. */
  | { kind: "queued"; commit: string; position: number }
  /** The run, or the wait, is over: it ended, failed or threw. */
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

/** That a gate waits for another one's run on `commit`. */
function describeWaiting(commit: string): string {
  return `waiting for another session's base run of base ${commit.slice(0, SHORT_COMMIT)}`;
}

/** That the run on `commit` waits for a run slot, at `position` in the host's queue. */
function describeInQueue(commit: string, position: number): string {
  return `base run of base ${commit.slice(0, SHORT_COMMIT)} ${describeQueued(position)}`;
}

/**
 * A run's events as lines, as `zita baseline` prints its own on stderr: what
 * the run checks and why when it begins, or that it waits for another
 * session's run or for a run slot, then each step as it starts and ends, each after `prefix`. Null for an event that prints nothing.
 */
export function describeBaseRunEvent(prefix: string, event: BaseRunEvent): string | null {
  if (event.kind === "begun") return `${prefix}: ${describeBaseRun(event.commit, event.why)}`;
  if (event.kind === "step") return `${prefix}: ${describeProgress(event.event)}`;
  if (event.kind === "waiting") return `${prefix}: ${describeWaiting(event.commit)}`;
  if (event.kind === "queued") return `${prefix}: ${describeInQueue(event.commit, event.position)}`;
  return null;
}

/** `text` cut to `length` characters, with an ellipsis when it was cut. */
function cut(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, Math.max(0, length - 1))}…`;
}

/** How long something has run, in whole seconds, as a person reads it: `0 s`, `12 s`, `4 min 12 s`. */
function elapsed(ms: number): string {
  return describeDuration(Math.max(0, Math.floor(ms / 1000)) * 1000);
}

/** What the status line becomes: a line shown, the line cleared, or nothing new. */
export type StatusChange = { kind: "show"; line: string } | { kind: "clear" } | { kind: "same" };

/** What the status line follows: a run that has begun, or a wait for another one. */
type Followed =
  | {
      kind: "run";
      commit: string;
      why: BaseRunWhy;
      phases: Phase[];
      /** The phase running, or null before the first. */
      phase: Phase | null;
      /** When the phase began. */
      phaseSince: number;
      /** The steps of the phase still running, in the order they started, with when each started. */
      running: { step: string; since: number }[];
    }
  | { kind: "waiting"; commit: string; since: number }
  | { kind: "queued"; commit: string; position: number; since: number };

/** The line for `followed` at `at`, or null before the run's first phase. */
function lineOf(followed: Followed, at: number): string | null {
  if (followed.kind === "waiting")
    return `zita: ${describeWaiting(followed.commit)} · ${elapsed(at - followed.since)}`;
  if (followed.kind === "queued") return `zita: ${describeInQueue(followed.commit, followed.position)} · ${elapsed(at - followed.since)}`;
  if (followed.phase === null) return null;
  const number = followed.phases.indexOf(followed.phase) + 1;
  const head = `zita: ${describeBaseRun(followed.commit, followed.why)} · step ${String(number)}/${String(followed.phases.length)}: `;
  const latest = followed.running.at(-1);
  // The time is never cut: it is what tells a busy run from a stuck screen.
  const tail = ` · ${elapsed(at - (latest?.since ?? followed.phaseSince))}`;
  return head + cut(latest?.step ?? followed.phase, MAX_STATUS_LENGTH - head.length - tail.length) + tail;
}

/** What the status line shows of a run on the base commit, as its events come and as time passes. */
export interface BaseRunStatus {
  /** What the line becomes after `event`. */
  apply(event: BaseRunEvent): StatusChange;
  /** What the line becomes as time passes: the running step's time moves on. */
  tick(): StatusChange;
  /** Whether a run or a wait is followed now, so the time moves on. */
  readonly active: boolean;
}

/**
 * Follows one run's events and gives, for each, what the status line
 * becomes. The line says what the run checks and why, the phase's number
 * among them all, the latest step still running in it, else the phase
 * itself, and how long that has run: `zita: first check of base abc1234, may
 * take minutes · step 3/5: the code scans · 1 min 12 s`. While another
 * session runs it: `zita: waiting for another session's base run of base
 * abc1234 · 12 s`. `now` is the clock.
 */
export function baseRunStatus(now: () => number = Date.now): BaseRunStatus {
  let followed: Followed | null = null;
  // The line shown now, or null when none is: a line that would not change is not given again.
  let shownLine: string | null = null;
  const same: StatusChange = { kind: "same" };
  const shown = (): StatusChange => {
    if (followed === null) return same;
    const line = lineOf(followed, now());
    if (line === null || line === shownLine) return same;
    shownLine = line;
    return { kind: "show", line };
  };
  const apply = (event: BaseRunEvent): StatusChange => {
    if (event.kind === "begun") {
      followed = { kind: "run", commit: event.commit, why: event.why, phases: [...event.phases], phase: null, phaseSince: now(), running: [] };
      return shown();
    }
    if (event.kind === "waiting") {
      followed = { kind: "waiting", commit: event.commit, since: now() };
      return shown();
    }
    if (event.kind === "queued") {
      // A new place in the same queue: the wait goes on, and so does its time.
      const since = followed?.kind === "queued" ? followed.since : now();
      followed = { kind: "queued", commit: event.commit, position: event.position, since };
      return shown();
    }
    if (event.kind === "ended") {
      const wasShown = shownLine !== null;
      followed = null;
      shownLine = null;
      return wasShown ? { kind: "clear" } : same;
    }
    const run = followed;
    if (run?.kind !== "run") return same;
    switch (event.kind) {
      case "planned":
        run.phases = [...event.phases];
        // A phase running now that the plan leaves out is still counted.
        if (run.phase !== null && !run.phases.includes(run.phase)) run.phases.push(run.phase);
        return shown();
      case "phase":
        // A phase the run did not list is counted after the others, never dropped.
        if (!run.phases.includes(event.phase)) run.phases.push(event.phase);
        run.phase = event.phase;
        run.phaseSince = now();
        run.running = [];
        return shown();
      case "step": {
        const { step, kind } = event.event;
        if (kind === "running") return same;
        run.running = kind === "started" ? [...run.running, { step, since: now() }] : run.running.filter((each) => each.step !== step);
        return shown();
      }
    }
  };
  return {
    apply,
    tick: shown,
    get active() {
      return followed !== null;
    },
  };
}

/** How often the time on the status line moves on. */
const TICK_MS = 1000;

/**
 * Shows a run on the base commit through `set` (a line, or undefined to
 * clear it), from its events, and moves the time on once a second while it
 * runs or waits. The clock runs on this side alone: the run sends no event
 * for it, and the clock stops with the event that ends the run.
 */
export function showBaseRun(set: (line: string | undefined) => void, now: () => number = Date.now): (event: BaseRunEvent) => void {
  const status = baseRunStatus(now);
  let clock: ReturnType<typeof setInterval> | null = null;
  const show = (change: StatusChange) => {
    if (change.kind !== "same") set(change.kind === "show" ? change.line : undefined);
  };
  return (event) => {
    show(status.apply(event));
    if (status.active && clock === null) {
      clock = setInterval(() => show(status.tick()), TICK_MS);
      // The clock alone never keeps the process alive.
      clock.unref();
    } else if (!status.active && clock !== null) {
      clearInterval(clock);
      clock = null;
    }
  };
}
