/**
 * The override record: how a commit or push hook outside pi learns a live
 * session's zone override.
 *
 * The override itself lives in the session's memory. While it is set, the
 * session keeps a copy in zita's folder for the checkout, one file per pi
 * process, naming the process and its start time. A hook honours a record
 * only while that very process runs (same process ID, same start time); a
 * record from a dead or reused process is ignored and removed.
 */
import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { isZone, type Zone, type ZoneOverride, type ZoneSession, type ZoneState } from "./zones.ts";

/** The folder, in zita's folder for the checkout, that holds the records. */
const RECORDS_DIR = "zone-overrides";

const RecordSchema = z.strictObject({
  pid: z.number().int().positive(),
  /** The process's start time, as the system reports it: with the ID, it names one process. */
  started: z.string().min(1),
  zones: z.record(z.string(), z.enum(["on", "off"])),
});

/**
 * When the process `pid` started, as `ps` reports it; null when it does not
 * run or cannot be asked. The same call on the same process always gives the
 * same text, so the writer and the hook compare like with like.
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

const recordsIn = (stateDir: string) => join(stateDir, RECORDS_DIR);
const recordFile = (stateDir: string, pid: number) => join(recordsIn(stateDir), `${String(pid)}.json`);

/** Where this process stands: its ID and start time; null start when it cannot be read. */
export interface ProcessIdentity {
  pid: number;
  started: string | null;
}

/**
 * Writes the record of `override` for this process, or removes it when the
 * override is empty. Returns why it could not be written, or null.
 */
export async function saveRecord(stateDir: string, self: ProcessIdentity, override: ZoneOverride): Promise<string | null> {
  const file = recordFile(stateDir, self.pid);
  if (override.size === 0) {
    await rm(file, { force: true });
    return null;
  }
  if (self.started === null) return "the start time of this pi process cannot be read";
  // Written aside and renamed, so a hook never reads half a record.
  const aside = `${file}.${String(Date.now())}.tmp`;
  try {
    await mkdir(recordsIn(stateDir), { recursive: true });
    await writeFile(aside, JSON.stringify({ pid: self.pid, started: self.started, zones: Object.fromEntries(override) }));
    await rename(aside, file);
    return null;
  } catch (error) {
    await rm(aside, { force: true }).catch(() => undefined);
    return (error as Error).message;
  }
}

/** Removes this process's record, if any. */
export async function removeRecord(stateDir: string, pid: number): Promise<void> {
  await rm(recordFile(stateDir, pid), { force: true });
}

/**
 * The overrides of the live sessions in this checkout. A record whose process
 * is gone, or is another process with the same ID, is removed; one that
 * cannot be read is ignored.
 */
export async function liveSessions(stateDir: string): Promise<ZoneSession[]> {
  let names: string[];
  try {
    names = await readdir(recordsIn(stateDir));
  } catch {
    return [];
  }
  const sessions: ZoneSession[] = [];
  for (const name of names.filter((entry) => entry.endsWith(".json")).toSorted()) {
    const file = join(recordsIn(stateDir), name);
    let record: z.infer<typeof RecordSchema>;
    try {
      const parsed = RecordSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
      if (!parsed.success) continue;
      record = parsed.data;
    } catch {
      continue;
    }
    if (!isRunning(record.pid)) {
      await rm(file, { force: true });
      continue;
    }
    const started = processStart(record.pid);
    // The process runs but its start time cannot be read here: neither proven its own nor gone. Ignored, kept.
    if (started === null) continue;
    if (started !== record.started) {
      await rm(file, { force: true });
      continue;
    }
    const override = new Map<Zone, ZoneState>();
    for (const [zone, state] of Object.entries(record.zones)) if (isZone(zone)) override.set(zone, state);
    if (override.size > 0) sessions.push({ label: `pi process ${String(record.pid)}`, override });
  }
  return sessions;
}
