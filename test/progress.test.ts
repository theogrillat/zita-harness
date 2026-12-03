/**
 * What a long run says while it works (`zita baseline`, `/zita baseline`):
 * a line when each step starts and ends, and once a minute the step still
 * running. The command and session seams test the lines in place; this tests
 * the clock, which they cannot wait for.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { describeProgress, reportProgress, type ProgressEvent } from "../src/progress.ts";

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
