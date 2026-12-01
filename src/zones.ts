/**
 * Zones: the groups of check IDs, named by their prefix.
 *
 * The list is fixed in zita; a repo cannot define a zone. A repo turns a zone
 * off by default in `.zita/checks.json`, and a developer overrides that for a
 * session. A zone only filters applied checks: a check runs when its status is
 * `applied` and its zone is on, never otherwise.
 */

/** Every zone zita defines, in the order `/zita zones` lists them. */
export const ZONES = [
  { id: "ARC", name: "architecture" },
  { id: "BLD", name: "build" },
  { id: "CTX", name: "context" },
  { id: "DAT", name: "data and state" },
  { id: "DES", name: "design" },
  { id: "FEA", name: "features" },
  { id: "PRD", name: "production" },
  { id: "SIM", name: "simplicity" },
  { id: "TST", name: "tests" },
] as const;

export type Zone = (typeof ZONES)[number]["id"];
export type ZoneState = "on" | "off";

const ZONE_IDS: ReadonlySet<string> = new Set(ZONES.map((zone) => zone.id));

export function isZone(value: string): value is Zone {
  return ZONE_IDS.has(value);
}

/** The zone of a check ID (`DAT-6` is in `DAT`); null when its prefix is not a zone. */
export function zoneOf(checkId: string): Zone | null {
  const prefix = checkId.split("-")[0] ?? "";
  return isZone(prefix) ? prefix : null;
}

/** A session's override: the zones it turned on or off, over the repo default. */
export type ZoneOverride = ReadonlyMap<Zone, ZoneState>;

/** A live session holding an override, as the hooks see it. */
export interface ZoneSession {
  /** How the session is named where a zone's source is shown: `this session`, or its pi process. */
  label: string;
  override: ZoneOverride;
}

/** One zone's effective state, and where it comes from. */
export interface ZoneView {
  zone: Zone;
  name: string;
  on: boolean;
  /** `repo default`, or the sessions whose override set it. */
  source: string;
}

/**
 * The effective zones: the repo default, overridden by the live sessions that
 * hold an override. With several, a zone is on when any of them has it on, so
 * a commit is checked as strictly as the strictest session.
 */
export function effectiveZones(repoOff: ReadonlySet<Zone>, sessions: readonly ZoneSession[]): ZoneView[] {
  return ZONES.map(({ id, name }) => {
    const byDefault = !repoOff.has(id);
    const states = sessions.map((session) => (session.override.get(id) ?? (byDefault ? "on" : "off")) === "on");
    const on = sessions.length === 0 ? byDefault : states.some(Boolean);
    if (on === byDefault) return { zone: id, name, on, source: "repo default" };
    const setters = sessions.filter((session) => session.override.get(id) === (on ? "on" : "off")).map((session) => session.label);
    return { zone: id, name, on, source: `session override (${setters.join(", ")})` };
  });
}

/** Whether a check ID's zone is on in `zones`. An ID with no zone is never turned off by one. */
export function zoneIsOn(zones: readonly ZoneView[], checkId: string): boolean {
  const zone = zoneOf(checkId);
  return zone === null || zones.find((view) => view.zone === zone)?.on !== false;
}

/** The applied IDs whose zone is on: the ones that run. */
export function runnable(applied: ReadonlySet<string>, zones: readonly ZoneView[]): ReadonlySet<string> {
  return new Set([...applied].filter((id) => zoneIsOn(zones, id)));
}

/** One line per zone that is off, with why; empty when every zone is on. */
export function describeZonesOff(zones: readonly ZoneView[]): string[] {
  return zones.filter((view) => !view.on).map((view) => `- ${view.zone} (${view.name}): ${view.source}`);
}

/** `/zita zones`: every zone with its state and source. */
export function describeZones(zones: readonly ZoneView[]): string[] {
  const width = Math.max(...zones.map((view) => `${view.zone} ${view.name}`.length));
  return zones.map((view) => `${`${view.zone} ${view.name}`.padEnd(width)}  ${view.on ? "on " : "off"}  ${view.source}`);
}
