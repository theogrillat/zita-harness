/**
 * The zones of one pi session: the repo default, and the developer's
 * override for this session.
 *
 * The override is held in memory only: `/reload` and a new session load zita
 * afresh and start from the repo default.
 */
import { effectiveZones, zoneIsOn, type Zone, type ZoneSession, type ZoneState, type ZoneView } from "./zones.ts";

/** How this session is named beside a zone it overrides. */
const THIS_SESSION = "this session";

export class SessionZones {
  private override = new Map<Zone, ZoneState>();
  /**
   * The repo default the per-edit checks follow, read from `.zita/checks.json`
   * at session start, as they read the statuses: a change to `.zita/` reaches
   * them at the next reload. The commands and the turn end read the file afresh.
   */
  private repoOff: ReadonlySet<Zone> = new Set();

  /** The session's override, as the one session over the repo default. */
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

  /** Sets a zone for this session. */
  set(zone: Zone, state: ZoneState): void {
    this.override.set(zone, state);
  }

  /** Goes back to the repo default. */
  reset(): void {
    this.override.clear();
  }

  /** A session starts from the repo default, `repoOff`. */
  startIn(repoOff: ReadonlySet<Zone>): void {
    this.repoOff = repoOff;
    this.override.clear();
  }

  /** The session ends: the override goes. */
  end(): void {
    this.override.clear();
  }
}
