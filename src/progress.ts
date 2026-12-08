/**
 * What a long run says while it works, so a person can tell a slow run from a
 * stuck one: a line when each step starts and when it ends, with how long it
 * took, and once a minute the latest step still running. `zita baseline`
 * prints the lines on stderr; `/zita baseline` shows them to the developer;
 * `zita check --timings` prints them on stderr, each after how far into the
 * run it came. A step is a unit the run already has: a check, a repo's
 * command, the code scans, the rules and lint, a type check.
 */

/** One thing a run says of a step. */
export type ProgressEvent =
  | { kind: "started"; step: string }
  | { kind: "running"; step: string; ms: number }
  /** `findings` is null for a step that finds nothing itself, such as a repo's command. */
  | { kind: "finished"; step: string; ms: number; findings: number | null }
  | { kind: "did not run"; step: string; ms: number; reason: string };

/** Runs the steps of a run, saying what each does. */
export interface Progress {
  /** Runs `work` as the step `name`. `findings` counts what it found. A failure is said, and goes on to the caller. */
  step<T>(name: string, work: () => Promise<T>, findings?: (result: T) => number): Promise<T>;
  /**
   * Says that the run moves on to the phase `name`, one of `PHASES`: a group
   * of steps that is known before the run starts, so it can be counted. Only
   * the run on the base commit listens; `zita baseline` says each step alone.
   */
  phase?(name: Phase): void;
  /** Says, before the first phase, which phases the run goes through, in order. */
  plan?(phases: Phase[]): void;
}

/**
 * The phases of a run over the whole repo, in the order they run. The copy is
 * the run on the base commit's own; the others are what a baseline runs.
 */
export const PHASES = {
  copy: "the copy of the base commit",
  checks: "the git and tool checks",
  scans: "the code scans",
  rules: "the rules",
  lint: "lint",
  types: "the type check",
} as const;
/** One phase of a run over the whole repo, by what a person reads. */
export type Phase = (typeof PHASES)[keyof typeof PHASES];

/** A run that says nothing: a gate's own checks without `--timings`, and a baseline asked to be quiet. */
export const SILENT: Progress = { step: (_name, work) => work() };

const MINUTE_MS = 60_000;
const SECOND_MS = 1000;

/** How long something took, as a person reads it: `0.4 s`, `12 s`, `4 min 12 s`. */
export function describeDuration(ms: number): string {
  if (ms < 10 * SECOND_MS) return `${(Math.floor(ms / 100) / 10).toFixed(1).replace(/\.0$/, "")} s`;
  if (ms < MINUTE_MS) return `${String(Math.floor(ms / SECOND_MS))} s`;
  const minutes = Math.floor(ms / MINUTE_MS);
  const seconds = Math.floor((ms % MINUTE_MS) / SECOND_MS);
  return seconds === 0 ? `${String(minutes)} min` : `${String(minutes)} min ${String(seconds)} s`;
}

const plural = (count: number, word: string) => `${String(count)} ${word}${count === 1 ? "" : "s"}`;

/** One event as a line. */
export function describeProgress(event: ProgressEvent): string {
  switch (event.kind) {
    case "started":
      return `started ${event.step}`;
    case "running":
      return `still running ${event.step}, ${String(Math.floor(event.ms / MINUTE_MS))} min`;
    case "finished":
      return `finished ${event.step} in ${describeDuration(event.ms)}${event.findings === null ? "" : `: ${plural(event.findings, "finding")}`}`;
    case "did not run":
      return `${event.step} did not run, after ${describeDuration(event.ms)}: ${event.reason}`;
  }
}

/** How far into a run something happened, to the tenth of a second: `+0.0 s`, `+83.4 s`. Seconds alone, so lines line up and sort. */
export function describeOffset(ms: number): string {
  return `+${(Math.max(0, ms) / SECOND_MS).toFixed(1)} s`;
}

/** How many of the longest steps a timeline sums up at its end. */
const LONGEST_LISTED = 25;

/** A run's timeline: a progress that stamps its lines, and sums the run up at its end. */
export interface Timeline extends Progress {
  /** `line`, after how far into the run it came: for a line the run prints besides its steps. */
  stamp(line: string): string;
  /** The whole run's time, then its longest steps, longest first. */
  summary(): string[];
  /** Ends the clock that says a step is still running. */
  stop(): void;
}

/**
 * A run's timeline, for `zita check <stage> --timings`: each step's lines, as
 * `reportProgress` says them, after how far into the run they came, and any
 * other line the run prints there (`stamp`) the same way. `summary` gives the
 * whole run's time and its longest steps, longest first, each with when it
 * started: a step that starts late waited for another. Steps nest: a check
 * holds its test commands, so their times overlap.
 */
export function timeline(write: (line: string) => void, now: () => number = Date.now): Timeline {
  const start = now();
  const stamp = (line: string) => `zita timings ${describeOffset(now() - start)}: ${line}`;
  const ended: { step: string; from: number; ms: number; ran: boolean }[] = [];
  const progress = reportProgress((event) => {
    write(stamp(describeProgress(event)));
    if (event.kind === "finished" || event.kind === "did not run")
      ended.push({ step: event.step, from: now() - start - event.ms, ms: event.ms, ran: event.kind === "finished" });
  }, now);
  return {
    step: progress.step.bind(progress),
    stop: progress.stop,
    stamp,
    summary: () => {
      const whole = `zita timings: the whole run took ${describeDuration(now() - start)}`;
      if (ended.length === 0) return [whole];
      return [
        `${whole}; the longest steps, with when each started:`,
        ...ended
          .toSorted((one, other) => other.ms - one.ms)
          .slice(0, LONGEST_LISTED)
          .map(({ step, from, ms, ran }) => `  ${describeDuration(ms)} from ${describeOffset(from)}: ${step}${ran ? "" : " (did not run)"}`),
      ];
    },
  };
}

/**
 * A progress that tells `tell` of each step. Once a minute, the latest step
 * still running that has run for a minute or more is said again. `stop` ends
 * the clock: call it when the run ends.
 */
export function reportProgress(tell: (event: ProgressEvent) => void, now: () => number = Date.now): Progress & { stop(): void } {
  // The steps running now, in the order they started.
  const running = new Map<number, { step: string; start: number }>();
  let next = 0;
  const clock = setInterval(() => {
    const latest = [...running.values()].at(-1);
    const ms = latest === undefined ? 0 : now() - latest.start;
    if (latest !== undefined && ms >= MINUTE_MS) tell({ kind: "running", step: latest.step, ms });
  }, MINUTE_MS);
  // The clock alone never keeps the process alive.
  clock.unref();
  return {
    async step<T>(name: string, work: () => Promise<T>, findings?: (result: T) => number): Promise<T> {
      const id = next++;
      const start = now();
      running.set(id, { step: name, start });
      tell({ kind: "started", step: name });
      try {
        const result = await work();
        tell({ kind: "finished", step: name, ms: now() - start, findings: findings === undefined ? null : findings(result) });
        return result;
      } catch (error) {
        tell({ kind: "did not run", step: name, ms: now() - start, reason: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        running.delete(id);
      }
    },
    stop: () => clearInterval(clock),
  };
}
