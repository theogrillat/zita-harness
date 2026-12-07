/**
 * The lock of the run on the base commit: one per checkout and base commit,
 * so two gates that need the same run run it once. The lock is a file in
 * zita's folder for the checkout, naming the process that holds it and its
 * start time. A gate that finds it held by a live process waits for it to go;
 * one held by a process that is gone, or by another process with the same ID,
 * is taken over.
 */
import { link, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { isRunning, processStart, type ProcessIdentity } from "../zone-records.ts";

const OwnerSchema = z.strictObject({ pid: z.number().int().positive(), started: z.string().min(1).nullable() });

/** The lock's file for `commit`, in zita's folder for the checkout. */
export function lockFile(stateDir: string, commit: string): string {
  return join(stateDir, `base-run.${commit}.lock`);
}

/** Whether the process the lock names still runs: same ID, and the same start time when it was known. */
function ownerAlive(owner: z.infer<typeof OwnerSchema>): boolean {
  if (!isRunning(owner.pid)) return false;
  if (owner.started === null) return true;
  const started = processStart(owner.pid);
  // It runs but its start time cannot be read here: not proven gone, so it is waited for.
  return started === null || started === owner.started;
}

/** What holds the lock now: a live owner, nobody, or an owner that is gone (or a file that names none). */
async function holder(file: string): Promise<"live" | "free" | "gone"> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "free" : "gone";
  }
  const owner = (() => {
    try {
      return OwnerSchema.safeParse(JSON.parse(text));
    } catch {
      return null;
    }
  })();
  // The file is written whole before it takes the lock's name: one that does not read is left by something else.
  if (owner === null || !owner.success) return "gone";
  return ownerAlive(owner.data) ? "live" : "gone";
}

/** Takes the lock for `self` if nobody holds it. True when taken. */
async function take(file: string, self: ProcessIdentity): Promise<boolean> {
  // Written whole aside, then linked to the lock's name: linking fails if the name is taken, so only one gate gets it.
  const aside = `${file}.${String(self.pid)}.${randomUUID()}`;
  await writeFile(aside, JSON.stringify({ pid: self.pid, started: self.started }));
  try {
    await link(aside, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await rm(aside, { force: true });
  }
}

/** How often a waiting gate looks at the lock again. */
const POLL_MS = 250;

/** This process, as a lock names it. */
export function thisProcess(): ProcessIdentity {
  return { pid: process.pid, started: processStart(process.pid) };
}

/**
 * Takes the lock of `commit`'s run in `stateDir`. While a live process holds
 * it, `waiting` is called once and this waits; it returns once the lock is
 * taken, telling whether it had to wait. A lock whose owner is gone is
 * removed and taken. Call `release` when the run is over.
 */
export async function lockBaseRun(
  stateDir: string,
  commit: string,
  waiting: () => void,
  self: ProcessIdentity = thisProcess(),
): Promise<{ waited: boolean; release: () => Promise<void> }> {
  const file = lockFile(stateDir, commit);
  let waited = false;
  for (;;) {
    if (await take(file, self)) return { waited, release: () => rm(file, { force: true }) };
    const state = await holder(file);
    if (state === "gone") {
      await rm(file, { force: true });
      continue;
    }
    if (state === "live") {
      if (!waited) waiting();
      waited = true;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }
}
