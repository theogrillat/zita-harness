/**
 * The zones of one pi session: the repo default, and the developer's
 * override for this session.
 *
 * The override is held in memory only: `/reload` and a new session load zita
 * afresh and start from the repo default. While it is set, the override
 * record in zita's folder for the checkout follows it, written only here, so
 * the commit and push hooks see what this session sees. The record goes on
 * reset and when the session ends.
 */
import { processStart, removeRecord, saveRecord, type ProcessIdentity } from "./zone-records.ts";
import { effectiveZones, zoneIsOn, type Zone, type ZoneSession, type ZoneState, type ZoneView } from "./zones.ts";

/** How this session is named beside a zone it overrides: with its process, as the hooks name it. */
const THIS_SESSION = `this session, pi process ${String(process.pid)}`;

export class SessionZones {
  private override = new Map<Zone, ZoneState>();
  /**
   * The repo default the per-edit checks follow, read from `.zita/checks.json`
   * at session start, as they read the statuses: a change to `.zita/` reaches
   * them at the next reload. The commands and the gates read the file afresh.
   */
  private repoOff: ReadonlySet<Zone> = new Set();
  /** zita's folder for the checkout the record was written in, while there is one. */
  private recordDir: string | null = null;
  private self: ProcessIdentity | null = null;

  /** This pi process, read once: its start time does not change. */
  private identity(): ProcessIdentity {
    this.self ??= { pid: process.pid, started: processStart(process.pid) };
    return this.self;
  }

  /** The session's override, as one live session among the hooks' would be. */
  sessions(): ZoneSession[] {
    return this.override.size === 0 ? [] : [{ label: THIS_SESSION, override: new Map(this.override) }];
  }

  /** Every zone's state in this session over `repoOff` (by default the one read at session start), and where it comes from. */
  view(repoOff: ReadonlySet<Zone> = this.repoOff): ZoneView[] {
    return effectiveZones(repoOff, this.sessions());
  }

  /** Whether a check ID's zone is on in this session. */
  isOn(checkId: string): boolean {
    return zoneIsOn(this.view(), checkId);
  }

  /** Sets a zone for this session and updates the record. Returns why the record could not be written, or null. */
  async set(stateDir: string, zone: Zone, state: ZoneState): Promise<string | null> {
    this.override.set(zone, state);
    return this.save(stateDir);
  }

  /** Goes back to the repo default and removes the record. */
  async reset(): Promise<void> {
    this.override.clear();
    await this.drop();
  }

  /**
   * Removes a record this process left in `stateDir`, such as from a session
   * that ended without cleaning up. A session starts from the repo default, `repoOff`.
   */
  async startIn(stateDir: string, repoOff: ReadonlySet<Zone>): Promise<void> {
    this.repoOff = repoOff;
    this.override.clear();
    await this.drop();
    await removeRecord(stateDir, process.pid).catch(() => undefined);
  }

  /** The session ends: the override and its record go. */
  async end(): Promise<void> {
    this.override.clear();
    await this.drop();
  }

  private async save(stateDir: string): Promise<string | null> {
    if (this.recordDir !== null && this.recordDir !== stateDir) await this.drop();
    const problem = await saveRecord(stateDir, this.identity(), this.override);
    this.recordDir = problem === null && this.override.size > 0 ? stateDir : null;
    return problem;
  }

  private async drop(): Promise<void> {
    if (this.recordDir === null) return;
    const dir = this.recordDir;
    this.recordDir = null;
    await removeRecord(dir, process.pid).catch(() => undefined);
  }
}
