/**
 * The last push run of a checkout, kept in zita's folder for it, so the next
 * push of the same change takes it over instead of running every check again:
 * a retry, the git hook after zita's check in pi, or a rebase that left the
 * branch's files as they were. Its key is the change, the checks that ran,
 * the repo's `.zita/` and zita's version (`checkChange`); not the base commit.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { FoundBefore } from "./turn-end/check-change.ts";
import type { CheckRun } from "./turn-end/run.ts";

/** The file's name inside zita's folder for one checkout. */
export const PUSH_RUN_FILE = "push-run.json";

/**
 * The parts of a run every reader of it reads first. The rest is not parsed:
 * the key names zita's version, so a run kept by another zita is never read
 * back as this one's.
 */
const RunSchema = z.looseObject({
  ran: z.array(z.string()),
  roleNotMapped: z.array(z.string()),
  unavailable: z.array(z.object({ check: z.string(), reason: z.string() })),
  findings: z.array(z.looseObject({ check: z.string(), blocking: z.boolean(), message: z.string() })),
});

const StoredSchema = z.strictObject({
  version: z.literal(1),
  /** When the run ran, ISO 8601. */
  at: z.iso.datetime(),
  key: z.string(),
  run: z.custom<CheckRun>((value) => RunSchema.safeParse(value).success),
});

/** The last push run: when it ran, and what it found before the disputes were read. */
export interface PushRun {
  at: Date;
  found: FoundBefore;
}

/** The last push run kept for the checkout; null when there is none, or it cannot be read. */
export async function readPushRun(stateDir: string): Promise<PushRun | null> {
  try {
    const parsed = StoredSchema.safeParse(JSON.parse(await readFile(join(stateDir, PUSH_RUN_FILE), "utf8")));
    if (!parsed.success) return null;
    const { at, key, run } = parsed.data;
    return { at: new Date(at), found: { key, run } };
  } catch {
    return null;
  }
}

/** Keeps a push run, found at `at`, as the checkout's last, in one step, through a temporary file renamed over it. */
export async function writePushRun(stateDir: string, { at, found }: PushRun): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const temporary = join(stateDir, `${PUSH_RUN_FILE}.${String(process.pid)}.${randomUUID()}`);
  await writeFile(temporary, JSON.stringify({ version: 1, at: at.toISOString(), key: found.key, run: found.run }));
  await rename(temporary, join(stateDir, PUSH_RUN_FILE));
}

const pad = (value: number) => String(value).padStart(2, "0");

/** When a run ran, as a person reads it, in the machine's time zone: `2026-12-08 14:48`. */
export function describeWhen(at: Date): string {
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}
