/**
 * The host's run slots: two fake runs, and more, in one temporary zita home.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { slotsDir, takeRunSlot, type RunSlot } from "../src/run-slots.ts";
import { makeDir, write } from "./helpers.ts";

let env: NodeJS.ProcessEnv;
beforeEach(() => {
  env = { ZITA_HOME: makeDir("zita-home-") };
});

/** A run that asks for a slot, with every place in the queue it was told. */
function run() {
  const told: number[] = [];
  let slot: RunSlot | null = null;
  const taken = takeRunSlot((position) => told.push(position), { env }).then((got) => {
    slot = got;
    return got;
  });
  return { told, taken, has: () => slot !== null };
}

/** A process that ran and is gone: its ID names no live process. */
const gone = () => spawnSync(process.execPath, ["-e", ""]).pid!;

/** Lets the queue look again a few times. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 800));

describe("the host's run slots", () => {
  test("with 2 slots held, a third run waits and starts when one frees, in arrival order", async () => {
    const first = await takeRunSlot(() => undefined, { env });
    const second = await takeRunSlot(() => undefined, { env });

    const third = run();
    await vi.waitFor(() => expect(third.told).toEqual([1]));
    const fourth = run();
    await vi.waitFor(() => expect(fourth.told).toEqual([2]));

    await first.release();
    const got = await third.taken;
    // The fourth came later: it moves up, and still waits.
    await vi.waitFor(() => expect(fourth.told).toEqual([2, 1]));
    await settle();
    expect(fourth.has()).toBe(false);

    await second.release();
    await fourth.taken;
    await got.release();
    await (await fourth.taken).release();
    // Nothing is left behind: no slot, no ticket.
    expect(readdirSync(slotsDir(env))).toEqual([]);
  });

  test("a released slot is given back once: a second release does not free another run's slot", async () => {
    const first = await takeRunSlot(() => undefined, { env });
    const second = await takeRunSlot(() => undefined, { env });
    await first.release();
    const third = await takeRunSlot(() => undefined, { env });
    await first.release();

    const fourth = run();
    await vi.waitFor(() => expect(fourth.told).toEqual([1]));
    await second.release();
    await (await fourth.taken).release();
    await third.release();
  });

  test("a slot whose owner died is freed for the next run, and so is a place in the queue", async () => {
    const dir = slotsDir(env);
    const dead = { pid: gone(), started: "Mon Jan  1 00:00:00 2024", token: "dead" };
    // The same ID as a live process, with another start time: another process that used the ID.
    const reused = { pid: process.pid, started: "Mon Jan  1 00:00:00 2024", token: "reused" };
    write(dir, "slot.0", JSON.stringify(dead));
    write(dir, "slot.1", JSON.stringify(reused));
    write(dir, "ticket.000000000001", JSON.stringify({ ...dead, token: "dead ticket" }));

    const told: number[] = [];
    const first = await takeRunSlot((position) => told.push(position), { env });
    const second = await takeRunSlot((position) => told.push(position), { env });

    expect(told).toEqual([]);
    expect(existsSync(join(dir, "ticket.000000000001"))).toBe(false);
    await first.release();
    await second.release();
  });

  test("a run whose wait is ended leaves the queue: the run after it moves up", async () => {
    const first = await takeRunSlot(() => undefined, { env });
    const second = await takeRunSlot(() => undefined, { env });
    const stop = new AbortController();
    const ended = takeRunSlot(() => undefined, { env, signal: stop.signal });
    const later = run();
    await vi.waitFor(() => expect(later.told).toEqual([2]));

    stop.abort(new Error("the session ended"));
    await expect(ended).rejects.toThrow("the session ended");
    await vi.waitFor(() => expect(later.told).toEqual([2, 1]));
    await first.release();
    await (await later.taken).release();
    await second.release();
  });

  test("runSlots: 1 in host.json allows one run at a time", async () => {
    write(env["ZITA_HOME"]!, "host.json", JSON.stringify({ runSlots: 1 }));
    const first = await takeRunSlot(() => undefined, { env });
    const second = run();
    await vi.waitFor(() => expect(second.told).toEqual([1]));
    await settle();
    expect(second.has()).toBe(false);

    await first.release();
    await (await second.taken).release();
  });

  test("with no host.json, or one without runSlots, two runs go at once and the third waits", async () => {
    for (const host of [null, "{}"]) {
      if (host !== null) write(env["ZITA_HOME"]!, "host.json", host);
      const first = await takeRunSlot(() => undefined, { env });
      const second = await takeRunSlot(() => undefined, { env });
      const third = run();
      await vi.waitFor(() => expect(third.told).toEqual([1]));
      await first.release();
      await second.release();
      await (await third.taken).release();
    }
  });
});
