import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { captureBaseline, lineChanges, pruneBaselines, restoreBaseline } from "../src/reviews/change-evidence.ts";
import { makeDir, makeRepo, write } from "./helpers.ts";

/** A pid above any OS pid limit, so no process can hold it. */
const DEAD_PID = 2_147_483_646;

test("a baseline kept for a session outlives its pi process: the session resumed still knows what the task started from", async () => {
  const repo = makeRepo();
  // Not committed when the task starts: only the kept copy holds it.
  write(repo, "a.ts", "export const a = 1;\n");
  const storage = join(makeDir("zita-state-"), "baselines");
  const capture = await captureBaseline(repo, undefined, storage);
  if (capture.status !== "available") throw new Error(capture.reason);
  await capture.baseline.keepFor("session-1");

  // pi exits: the session lets go of the baseline, and the next start prunes what exited processes left.
  await capture.baseline.release();
  const own = readdirSync(storage)[0]!;
  renameSync(join(storage, own), join(storage, `zita-baseline-${DEAD_PID}-kept`));
  await pruneBaselines(storage);

  write(repo, "a.ts", "export const a = 1;\nexport const b = 2;\n");
  const restored = await restoreBaseline(storage, "session-1");
  expect(await lineChanges(restored, join(repo, "a.ts"), "export const a = 1;\nexport const b = 2;\n")).toEqual({
    status: "available",
    hunks: [{ start: 2, added: 1, removed: [] }],
  });
  expect(await restoreBaseline(storage, "another-session")).toBeUndefined();
});

test("task-start copies go under the given folder, and copies left by exited processes are pruned", async () => {
  const repo = makeRepo();
  write(repo, "a.ts", "export const a = 1;\n");
  const storage = join(makeDir("zita-state-"), "baselines");

  const capture = await captureBaseline(repo, undefined, storage);
  expect(capture.status).toBe("available");
  const own = join(storage, readdirSync(storage)[0]!);
  expect(own).toMatch(new RegExp(`zita-baseline-${process.pid}-`));

  const stale = join(storage, `zita-baseline-${DEAD_PID}-abcdef`);
  mkdirSync(stale);
  const unrelated = join(storage, "keep-me");
  mkdirSync(unrelated);

  await pruneBaselines(storage);
  expect(existsSync(stale)).toBe(false);
  expect(existsSync(own)).toBe(true);
  expect(existsSync(unrelated)).toBe(true);

  if (capture.status === "available") await capture.baseline.dispose();
  expect(existsSync(own)).toBe(false);
  await pruneBaselines(join(storage, "missing"));
});
