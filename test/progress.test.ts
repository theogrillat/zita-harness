/**
 * What a long run says while it works (`zita baseline`, `/zita baseline`):
 * a line when each step starts and ends, and once a minute the step still
 * running. The command and session seams test the lines in place; this tests
 * the clock, which they cannot wait for.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { describeProgress, reportProgress, timeline, type ProgressEvent } from "../src/progress.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const MINUTE = 60_000;

/** Work that ends after `ms`, or fails then with `reason`. */
const after = (ms: number, reason?: string) =>
  new Promise<string[]>((done, fail) => setTimeout(() => (reason === undefined ? done(["a", "b", "c"]) : fail(new Error(reason))), ms));

describe("the progress of a run", () => {
  test("says when a step starts and ends, with how long it took and what it found, and once a minute that the latest step is still running", async () => {
    const lines: string[] = [];
    const progress = reportProgress((event) => lines.push(describeProgress(event)));

    const outer = progress.step("BLD-2 Tests pass", () => after(2.5 * MINUTE), (found) => found.length);
    const inner = progress.step("the test command of api", () => after(2.2 * MINUTE));
    await vi.advanceTimersByTimeAsync(2.5 * MINUTE);
    await Promise.all([outer, inner]);
    progress.stop();
    await vi.advanceTimersByTimeAsync(3 * MINUTE);

    expect(lines).toEqual([
      "started BLD-2 Tests pass",
      "started the test command of api",
      "still running the test command of api, 1 min",
      "still running the test command of api, 2 min",
      "finished the test command of api in 2 min 12 s",
      "finished BLD-2 Tests pass in 2 min 30 s: 3 findings",
    ]);
  });

  test("a timeline stamps each line with how far into the run it came, and sums up the run with its longest steps, longest first", async () => {
    const lines: string[] = [];
    const clock = timeline((line) => lines.push(line));

    await vi.advanceTimersByTimeAsync(1000);
    const gates = clock.step("TST-21, its turn in the gate queue", () => after(90_000));
    const scans = clock.step("the code scans", () => after(4200));
    const failing = clock.step("stryker", () => after(2000, "it crashed")).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(90_000);
    await Promise.all([gates, scans, failing]);
    lines.push(clock.stamp("zita check: first check of base abc1234, may take minutes"));
    clock.stop();

    expect(lines).toEqual([
      "zita timings +1.0 s: started TST-21, its turn in the gate queue",
      "zita timings +1.0 s: started the code scans",
      "zita timings +1.0 s: started stryker",
      "zita timings +3.0 s: stryker did not run, after 2 s: it crashed",
      "zita timings +5.2 s: finished the code scans in 4.2 s",
      "zita timings +91.0 s: finished TST-21, its turn in the gate queue in 1 min 30 s",
      "zita timings +91.0 s: zita check: first check of base abc1234, may take minutes",
    ]);
    expect(clock.summary()).toEqual([
      "zita timings: the whole run took 1 min 31 s; the longest steps, with when each started:",
      "  1 min 30 s from +1.0 s: TST-21, its turn in the gate queue",
      "  4.2 s from +1.0 s: the code scans",
      "  2 s from +1.0 s: stryker (did not run)",
    ]);
    expect(timeline(() => undefined).summary()).toEqual(["zita timings: the whole run took 0 s"]);
  });

  test("a step that fails says it did not run, and why; the failure goes on to the caller", async () => {
    const events: ProgressEvent[] = [];
    const progress = reportProgress((event) => events.push(event));

    const failing = progress.step("the type command of api", () => after(1500, "it ran past its time limit")).catch((error: unknown) => (error as Error).message);
    await vi.advanceTimersByTimeAsync(1500);

    expect(await failing).toBe("it ran past its time limit");
    expect(events.map(describeProgress)).toEqual(["started the type command of api", "the type command of api did not run, after 1.5 s: it ran past its time limit"]);
    progress.stop();
  });
});
