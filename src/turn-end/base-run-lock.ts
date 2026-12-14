/**
 * The lock of the run on the base commit: one per repo and base commit, so
 * two gates that need the same run, in any checkout of the repo, run it once.
 * The lock is a file in the folder the runs are kept in, naming the process that holds it and its
 * start time. A gate that finds it held by a live process waits for it to go;
 * one held by a process that is gone, or by another process with the same ID,
 * is taken over.
 *
 * The host's run slots are locks of the same kind (`run-slots.ts`): `tryLock`
 * takes one without waiting.
 */
import { link, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { isRunning, processStart, type ProcessIdentity } from "../process-identity.ts";

const OwnerSchema = z.strictObject({
  pid: z.number().int().positive(),
  started: z.string().min(1).nullable(),
  /** Names this hold of the lock: a gate removes the lock only while it still holds it. */
  token: z.string().min(1),
});
type Owner = z.infer<typeof OwnerSchema>;

/** The lock's file for `commit`, in the folder the runs on base commits are kept in. */
export function lockFile(stateDir: string, commit: string): string {
  return join(stateDir, `base-run.${commit}.lock`);
}

/** The lock's text, or null when nobody holds it. */
async function readLock(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The owner a lock's text names; null for a text that names none, which no gate writes. */
function ownerOf(text: string): Owner | null {
  try {
    const parsed = OwnerSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Whether the process the lock names still runs: same ID, and the same start
 * time when it was known. `known` holds the owners whose start time was
 * already read: asking `ps` again at each look would hold pi's thread.
 */
function ownerAlive(owner: Owner, known: Set<string>): boolean {
  if (!isRunning(owner.pid)) return false;
  if (owner.started === null || known.has(owner.token)) return true;
  const started = processStart(owner.pid);
  // It runs but its start time cannot be read here: not proven gone, so it is waited for.
  const alive = started === null || started === owner.started;
  if (alive) known.add(owner.token);
  return alive;
}

/** Takes the lock as `owner` if nobody holds it. True when taken. */
async function take(file: string, owner: Owner): Promise<boolean> {
  // Written whole aside, then linked to the lock's name: linking fails if the name is taken, so only one gate gets it.
  const aside = `${file}.${owner.token}`;
  await writeFile(aside, JSON.stringify(owner));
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

/**
 * Removes the lock if it still reads `text`. It is first moved aside, so two
 * gates that both found the same dead owner do not remove the lock one of
 * them took since: a lock moved aside that reads otherwise is put back.
 */
async function removeIfStill(file: string, text: string): Promise<void> {
  const aside = `${file}.${randomUUID()}.gone`;
  try {
    await rename(file, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    if ((await readFile(aside, "utf8")) !== text) await link(aside, file).catch(() => undefined);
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
 * The owners whose start time was already read, by their hold's token: a
 * caller that looks at the same locks again keeps one, so `ps` is asked once
 * per owner.
 */
export type KnownOwners = Set<string>;

/**
 * Takes the lock at `file` as `self` once, without waiting: null while a live
 * process holds it. A lock whose owner is gone is removed and taken. `release`
 * removes the lock only while this hold still has it.
 */
export async function tryLock(file: string, self: ProcessIdentity, known: KnownOwners): Promise<{ release: () => Promise<void> } | null> {
  const owner: Owner = { pid: self.pid, started: self.started, token: randomUUID() };
  for (;;) {
    if (await take(file, owner)) {
      const text = JSON.stringify(owner);
      return { release: () => removeIfStill(file, text) };
    }
    if (await heldAlive(file, known)) return null;
  }
}

/** Whether a live process holds the lock at `file`. A lock whose owner is gone, or that names none, is removed. */
export async function heldAlive(file: string, known: KnownOwners): Promise<boolean> {
  const text = await readLock(file);
  if (text === null) return false;
  const held = ownerOf(text);
  if (held !== null && ownerAlive(held, known)) return true;
  await removeIfStill(file, text);
  return false;
}

/**
 * Takes the lock of `commit`'s run in `stateDir`. While a live process holds
 * it, `waiting` is called once and this waits; it returns once the lock is
 * taken, telling whether it had to wait. A lock whose owner is gone is
 * removed and taken. Call `release` when the run is over: it removes the lock
 * only while this gate still holds it.
 */
export async function lockBaseRun(
  stateDir: string,
  commit: string,
  waiting: () => void,
  self: ProcessIdentity = thisProcess(),
): Promise<{ waited: boolean; release: () => Promise<void> }> {
  const file = lockFile(stateDir, commit);
  const known: KnownOwners = new Set();
  let waited = false;
  for (;;) {
    const held = await tryLock(file, self, known);
    if (held !== null) return { waited, release: held.release };
    if (!waited) waiting();
    waited = true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
