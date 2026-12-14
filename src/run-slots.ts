/**
 * The host's run slots: at most a few check runs at once on this machine,
 * whichever worktree or session starts them. A check run holds 6 to 10 GB at
 * its peak, so too many side by side fill the memory and every run slows
 * down (`docs/capacity-report.md`).
 *
 * Every check run zita starts takes a slot first: the turn-end run, the run
 * on the base commit and `zita baseline`. A run that finds every slot held
 * waits its turn, first come first served, before it loads any code or starts
 * any tool. Its time limits start with its tools, so the wait never counts.
 *
 * The slots and the queue are files in `<zitaHome>/slots/`, locks of the same
 * kind as the base run's (`base-run-lock.ts`): a slot is `slot.<n>`, and each
 * waiter holds a ticket, `ticket.<number>`, numbered after the last one, so
 * the lowest live ticket goes first. A slot or a ticket whose process is gone
 * is removed by the next one that looks. How many slots there are is the
 * host's setting: `runSlots` in `<zitaHome>/host.json`, 2 when not set.
 */
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { zitaHome } from "./home.ts";
import { heldAlive, thisProcess, tryLock, type KnownOwners } from "./turn-end/base-run-lock.ts";
import type { ProcessIdentity } from "./process-identity.ts";

/** The host's settings file, in zita's folder on the machine. */
const HOST_FILE = "host.json";

/** How many check runs may run at once when `host.json` does not say. */
const DEFAULT_RUN_SLOTS = 2;

const HostSchema = z.object({ runSlots: z.number().int().positive().optional() });

/** The folder that holds the slots and the queue. */
export const slotsDir = (env: NodeJS.ProcessEnv = process.env) => join(zitaHome(env), "slots");

/**
 * How many check runs may run at once on this host: `runSlots` in
 * `<zitaHome>/host.json`. The default when the file, or the key, is missing,
 * and when the file cannot be read as the host's settings.
 */
async function readRunSlots(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  try {
    const parsed = HostSchema.safeParse(JSON.parse(await readFile(join(zitaHome(env), HOST_FILE), "utf8")));
    return parsed.success ? (parsed.data.runSlots ?? DEFAULT_RUN_SLOTS) : DEFAULT_RUN_SLOTS;
  } catch {
    return DEFAULT_RUN_SLOTS;
  }
}

/** A slot held by this run. `release` gives it back; a second call does nothing. */
export interface RunSlot {
  release(): Promise<void>;
}

/** How often a waiting run looks at the slots again. */
const POLL_MS = 250;

const TICKET = /^ticket\.(\d+)$/;
const SLOT = /^slot\.\d+$/;
const ticketFile = (dir: string, number: number) => join(dir, `ticket.${String(number).padStart(16, "0")}`);
const slotFile = (dir: string, index: number) => join(dir, `slot.${String(index)}`);

/** The numbers of the live tickets in `dir`, lowest first. A ticket whose process is gone is removed. */
async function liveTickets(dir: string, known: KnownOwners): Promise<number[]> {
  const tickets = (await readdir(dir)).flatMap((name) => {
    const number = TICKET.exec(name)?.[1];
    return number === undefined ? [] : [{ name, number: Number(number) }];
  });
  const live: number[] = [];
  for (const { name, number } of tickets.toSorted((one, other) => one.number - other.number)) if (await heldAlive(join(dir, name), known)) live.push(number);
  return live;
}

/** How many slots in `dir` a live process holds, whatever their number. A slot whose process is gone is removed. */
async function heldSlots(dir: string, known: KnownOwners): Promise<number> {
  let held = 0;
  for (const name of await readdir(dir)) if (SLOT.test(name) && (await heldAlive(join(dir, name), known))) held += 1;
  return held;
}

/**
 * Takes a ticket in the queue, numbered by the clock in milliseconds, and
 * after every ticket there: a number never goes down, so a run that comes
 * later, even as an earlier one leaves the queue, goes after it.
 */
async function takeTicket(dir: string, self: ProcessIdentity, known: KnownOwners): Promise<{ number: number; release: () => Promise<void> }> {
  for (;;) {
    const number = Math.max(Date.now(), ((await liveTickets(dir, known)).at(-1) ?? 0) + 1);
    const ticket = await tryLock(ticketFile(dir, number), self, known);
    // Another run took that number first: the next look numbers this one after it.
    if (ticket !== null) return { number, release: ticket.release };
  }
}

/** Where the slots are, and when to stop waiting. */
export interface SlotPlace {
  /** Where zita's folder is: tests set their own. */
  env?: NodeJS.ProcessEnv;
  /** Ends the wait: the run leaves the queue and this throws the signal's reason. */
  signal?: AbortSignal;
}

/**
 * Takes one of the host's run slots. While every slot is held by a live
 * process, the run waits in the queue: `waiting` is told its place in it (1:
 * next) when it starts waiting and each time the place changes. Runs that
 * came before go first; a slot or a place held by a process that is gone is
 * taken over.
 */
export async function takeRunSlot(waiting: (position: number) => void, { env = process.env, signal }: SlotPlace = {}): Promise<RunSlot> {
  signal?.throwIfAborted();
  const dir = slotsDir(env);
  await mkdir(dir, { recursive: true });
  const self = thisProcess();
  const known: KnownOwners = new Set();
  const ticket = await takeTicket(dir, self, known);
  let shown: number | null = null;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const slots = await readRunSlots(env);
      const ahead = (await liveTickets(dir, known)).filter((number) => number < ticket.number).length;
      // Only as many runs as there are free slots may take one: the first in the queue.
      if (ahead < slots - (await heldSlots(dir, known)))
        for (let index = 0; index < slots; index += 1) {
          const slot = await tryLock(slotFile(dir, index), self, known);
          if (slot === null) continue;
          let released = false;
          return {
            release: async () => {
              if (released) return;
              released = true;
              await slot.release();
            },
          };
        }
      if (shown !== ahead + 1) {
        shown = ahead + 1;
        waiting(shown);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  } finally {
    await ticket.release();
  }
}

/** A run's slot, taken when the run first needs it and given back once: a run with nothing to check never takes one. */
export interface SlotTurn {
  /** Takes the slot, waiting for it when every one is held. A second call waits for the same slot. */
  take(): Promise<void>;
  /** Gives the slot back, if it was taken. A second call does nothing. */
  release(): Promise<void>;
}

/** The slot `take` gives, taken when the run first asks for it. A slot's own `release` gives it back once. */
export function slotWhenNeeded(take: () => Promise<RunSlot>): SlotTurn {
  let held: Promise<RunSlot> | null = null;
  return {
    take: async () => {
      held ??= take();
      await held;
    },
    release: async () => {
      await held?.then(
        (slot) => slot.release(),
        () => undefined,
      );
    },
  };
}

/** A run waiting in the queue, as a person reads it. */
export function describeQueued(position: number): string {
  return `waiting for a free run slot on this machine, position ${String(position)} in the queue`;
}
