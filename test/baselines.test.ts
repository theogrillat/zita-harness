import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { captureBaseline, pruneBaselines } from "../src/reviews/change-evidence.ts";
import { makeDir, makeRepo, write } from "./helpers.ts";

/** A pid above any OS pid limit, so no process can hold it. */
const DEAD_PID = 2_147_483_646;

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
