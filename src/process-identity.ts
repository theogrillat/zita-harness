/**
 * Which process is which: its ID and start time, which together name one
 * process, so that a lock left by a dead or reused process can be told from
 * a live one (`turn-end/base-run-lock.ts`, `run-slots.ts`).
 */
import { execFileSync } from "node:child_process";

/**
 * When the process `pid` started, as `ps` reports it; null when it does not
 * run or cannot be asked. The same call on the same process always gives the
 * same text, so the writer and the reader compare like with like.
 */
export function processStart(pid: number): string | null {
  try {
    const started = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return started === "" ? null : started;
  } catch {
    return null;
  }
}

/** Whether a process with the ID `pid` runs, whoever owns it. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // The process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Where this process stands: its ID and start time; null start when it cannot be read. */
export interface ProcessIdentity {
  pid: number;
  started: string | null;
}
