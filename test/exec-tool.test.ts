/**
 * A repo's command with a time limit: stopped with what it started, and the
 * run ends even when the command exited while something it started still
 * holds its output open.
 */
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { execTool } from "../src/tools.ts";
import { makeDir, write } from "./helpers.ts";

/** A script at `name` in a fresh folder, and where it writes the pid of the process it leaves running. */
function script(name: string, body: (pidFile: string) => string): { file: string; pidFile: string } {
  const dir = makeDir("zita-exec-");
  const pidFile = join(dir, "sleeper.pid");
  const file = join(dir, name);
  chmodSync(write("/", file, `#!/bin/sh\n${body(pidFile)}`), 0o755);
  return { file, pidFile };
}

const sleeperOf = (pidFile: string) => Number(readFileSync(pidFile, "utf8").trim());

describe("a command with a time limit", () => {
  test("still running at its limit, it is stopped with what it started, and says it timed out", async () => {
    const { file, pidFile } = script("hang.sh", (pids) => `sleep 600 &\necho $! > "${pids}"\nwait\n`);

    const run = await execTool(file, [], makeDir(), process.env, 1000);

    expect(run).toMatchObject({ status: null, timedOut: true });
    await vi.waitFor(() => expect(() => process.kill(sleeperOf(pidFile), 0)).toThrow(), { timeout: 5000 });
  });

  test("one that exited while what it started holds its output ends at its limit all the same", async () => {
    const { file, pidFile } = script("leave.sh", (pids) => `sleep 600 &\necho $! > "${pids}"\nexit 0\n`);

    const run = await execTool(file, [], makeDir(), process.env, 1000);

    expect(run.timedOut).toBe(true);
    // What it left behind is no longer its child: zita cannot find it to stop it.
    process.kill(sleeperOf(pidFile), "SIGKILL");
  });

  test("one that ends in time runs as before", async () => {
    const { file } = script("quick.sh", () => "echo done\n");
    expect(await execTool(file, [], makeDir(), process.env, 5000)).toEqual({ status: 0, stdout: "done\n", stderr: "" });
  });
});
