import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { BlockingOverrides } from "./blocking.ts";
import { CHECKS, isCheckId, type CheckDefinition } from "./checks.ts";
import { isZone, type Zone } from "./zones.ts";

/** The manifest's file name inside a repo's `.zita/`: one status per check ID. */
export const CHECKS_FILE = "checks.json";

/** The statuses a repo gives a check ID. Only `applied` checks run. */
export const STATUSES = ["applied", "not-applicable", "pending"] as const;
export type CheckStatus = (typeof STATUSES)[number];

const EntrySchema = z.strictObject({
  status: z.enum(STATUSES),
  reason: z.string().optional(),
  /** Overrides zita's default for whether this ID's findings block. */
  blocking: z.boolean().optional(),
});

/** Strict schema for `.zita/checks.json`. Unknown keys are rejected; check IDs are judged after parsing. */
export const ManifestSchema = z.strictObject({
  checks: z.record(z.string(), EntrySchema),
  /** The repo's default per zone. Judged after parsing: a bad entry is flagged and ignored, never fatal. */
  zones: z.unknown().optional(),
});

/** One check ID and what the repo says about it. */
export interface CheckRow {
  check: CheckDefinition;
  /** `null` when the repo gives the ID no status. */
  status: CheckStatus | null;
  /** The reason the repo gives, trimmed; `null` when there is none. */
  reason: string | null;
  /** The repo's override of whether this ID blocks; `null` keeps zita's default. */
  blocking: boolean | null;
}

/** Something wrong with the manifest. None of them turns zita off. */
export type ManifestFlag =
  | { kind: "no-status"; id: string }
  | { kind: "unknown-id"; id: string }
  | { kind: "no-reason"; id: string; status: Exclude<CheckStatus, "applied"> }
  | { kind: "zones-not-object" }
  | { kind: "unknown-zone"; zone: string }
  | { kind: "bad-zone-value"; zone: Zone; value: string };

/** The repo's manifest, read and judged against zita's check IDs. */
export interface Manifest {
  file: string;
  /**
   * Why the file gave no statuses: `missing`, or why it is invalid. With a
   * problem, every ID counts as having no status. `null` when it was read.
   */
  problem: string | null;
  /** One row per check zita defines, in zita's order. */
  rows: CheckRow[];
  flags: ManifestFlag[];
  /** The IDs whose status is `applied`: the only ones whose checks run. */
  applied: ReadonlySet<string>;
  /** The repo's blocking overrides, for the IDs zita defines. */
  overrides: BlockingOverrides;
  /** The zones the repo turns off by default. A zone not listed, or listed `on`, is on. */
  zonesOff: ReadonlySet<Zone>;
}

/** The zones `zones` turns off, flagging each entry that is ignored. */
function judgeZones(zones: unknown, flags: ManifestFlag[]): Set<Zone> {
  const off = new Set<Zone>();
  if (zones === undefined) return off;
  if (typeof zones !== "object" || zones === null || Array.isArray(zones)) {
    flags.push({ kind: "zones-not-object" });
    return off;
  }
  for (const [zone, value] of Object.entries(zones)) {
    if (!isZone(zone)) flags.push({ kind: "unknown-zone", zone });
    else if (value === "off") off.add(zone);
    else if (value !== "on") flags.push({ kind: "bad-zone-value", zone, value: JSON.stringify(value) ?? String(value) });
  }
  return off;
}

function judge(file: string, problem: string | null, entries: Record<string, z.infer<typeof EntrySchema>>, zones?: unknown): Manifest {
  const flags: ManifestFlag[] = [];
  const rows = CHECKS.map((check): CheckRow => {
    const entry = Object.hasOwn(entries, check.id) ? entries[check.id] : undefined;
    if (entry === undefined) {
      flags.push({ kind: "no-status", id: check.id });
      return { check, status: null, reason: null, blocking: null };
    }
    const reason = entry.reason?.trim() || null;
    if (entry.status !== "applied" && reason === null) flags.push({ kind: "no-reason", id: check.id, status: entry.status });
    return { check, status: entry.status, reason, blocking: entry.blocking ?? null };
  });
  for (const id of Object.keys(entries)) {
    if (!isCheckId(id)) flags.push({ kind: "unknown-id", id });
  }
  const applied = new Set(rows.filter((row) => row.status === "applied").map((row) => row.check.id));
  const overrides = new Map(rows.flatMap((row) => (row.blocking === null ? [] : [[row.check.id, row.blocking] as const])));
  const zonesOff = judgeZones(zones, flags);
  return { file, problem, rows, flags, applied, overrides, zonesOff };
}

/**
 * How the reason of a `pending` status begins when the alignment has not
 * decided it yet: the developer stopped before reaching it. The status holds,
 * and the next alignment run picks it up.
 */
export const NOT_DECIDED = "not decided yet";

/** Whether a row is `pending` only because the alignment has not decided it yet. */
export function isNotDecided(row: CheckRow): boolean {
  return row.status === "pending" && row.reason !== null && row.reason.toLowerCase().startsWith(NOT_DECIDED);
}

/** Reads `<zitaDir>/checks.json` and judges it. Never throws: a bad file counts as no statuses. */
export function readManifest(zitaDir: string): Promise<Manifest> {
  return readManifestFile(join(zitaDir, CHECKS_FILE));
}

/**
 * Reads `file` as a manifest, through the same schema as `checks.json`: a
 * proposed manifest is judged exactly as the written one will be. Never
 * throws: a bad file counts as no statuses.
 */
export async function readManifestFile(file: string): Promise<Manifest> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return judge(file, code === "ENOENT" ? "missing" : `cannot be read (${code ?? String(error)})`, {});
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return judge(file, `not valid JSON: ${(error as Error).message}`, {});
  }
  const parsed = ManifestSchema.safeParse(data);
  if (!parsed.success) {
    const problem = parsed.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`)
      .join("; ");
    return judge(file, problem, {});
  }
  return judge(file, null, parsed.data.checks, parsed.data.zones);
}

/** The text of one flag. */
export function describeFlag(flag: ManifestFlag): string {
  switch (flag.kind) {
    case "no-status":
      return `${flag.id} has no status.`;
    case "unknown-id":
      return `${flag.id} is not a zita check ID; its status is ignored.`;
    case "no-reason":
      return `${flag.id} is ${flag.status} with no reason.`;
    case "zones-not-object":
      return "zones is not an object of zone names; it is ignored and every zone is on.";
    case "unknown-zone":
      return `zones: ${flag.zone} is not a zita zone; it is ignored.`;
    case "bad-zone-value":
      return `zones: ${flag.zone} is ${flag.value}, not "on" or "off"; it is ignored and the zone stays on.`;
  }
}

/** Counts of check IDs by status, `none` for IDs with no status. */
export function countStatuses(manifest: Manifest): Record<CheckStatus | "none", number> {
  const counts = { applied: 0, "not-applicable": 0, pending: 0, none: 0 };
  for (const row of manifest.rows) counts[row.status ?? "none"] += 1;
  return counts;
}

/**
 * The one warning shown at session start when the manifest has a problem or
 * flags, or `null` when it has none.
 */
export function manifestWarning(manifest: Manifest): string | null {
  if (manifest.problem !== null && manifest.problem !== "missing") {
    return `zita: ${manifest.file} is invalid: ${manifest.problem}. Every check counts as having no status, so none runs. /zita status lists them.`;
  }
  if (manifest.flags.length === 0) return null;
  const counts = new Map<ManifestFlag["kind"], number>();
  for (const flag of manifest.flags) counts.set(flag.kind, (counts.get(flag.kind) ?? 0) + 1);
  const parts: string[] = [];
  const noStatus = counts.get("no-status");
  if (noStatus !== undefined) parts.push(`${noStatus} check ID${noStatus === 1 ? " has" : "s have"} no status`);
  const unknown = counts.get("unknown-id");
  if (unknown !== undefined) parts.push(`${unknown} unknown ID${unknown === 1 ? "" : "s"}`);
  const noReason = counts.get("no-reason");
  if (noReason !== undefined) parts.push(`${noReason} status${noReason === 1 ? "" : "es"} with no reason`);
  const zones = (counts.get("zones-not-object") ?? 0) + (counts.get("unknown-zone") ?? 0) + (counts.get("bad-zone-value") ?? 0);
  if (zones > 0) parts.push(`${String(zones)} zone entr${zones === 1 ? "y" : "ies"} ignored`);
  const where = manifest.problem === "missing" ? `${manifest.file} is missing: ` : `${manifest.file}: `;
  return `zita: ${where}${parts.join(", ")}. /zita status lists them.`;
}
