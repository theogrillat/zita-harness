/**
 * Check seam: the `zones` section of `.zita/checks.json`, and how the live
 * sessions' overrides combine with it.
 */
import { describe, expect, test } from "vitest";
import { CHECKS } from "../src/checks.ts";
import { describeFlag, manifestWarning, readManifest } from "../src/manifest.ts";
import { effectiveZones, runnable, ZONES, zoneOf, type Zone, type ZoneState } from "../src/zones.ts";
import { allApplied, makeDir, write } from "./helpers.ts";

/** Reads a manifest that applies every ID and holds `zones`. */
async function manifestWith(zones: unknown) {
  const dir = makeDir();
  write(dir, "checks.json", JSON.stringify({ checks: allApplied(), zones }));
  return readManifest(dir);
}

const session = (label: string, entries: [Zone, ZoneState][]) => ({ label, override: new Map(entries) });
const stateOf = (views: ReturnType<typeof effectiveZones>, zone: Zone) => views.find((view) => view.zone === zone)!;

describe("the repo default", () => {
  test("every check ID is in one of zita's zones", () => {
    expect(ZONES.map((zone) => zone.id)).toEqual(["ARC", "BLD", "CTX", "DAT", "DES", "FEA", "PRD", "SIM", "TST"]);
    for (const check of CHECKS) expect(zoneOf(check.id), check.id).not.toBeNull();
  });

  test("a zone listed off is off; one listed on or not listed is on; nothing is flagged", async () => {
    const manifest = await manifestWith({ PRD: "off", TST: "on" });
    expect([...manifest.zonesOff]).toEqual(["PRD"]);
    expect(manifest.flags).toEqual([]);
    const runs = runnable(manifest.applied, effectiveZones(manifest.zonesOff, []));
    expect(runs.has("PRD-14")).toBe(false);
    expect(runs.has("TST-7")).toBe(true);
    expect(runs.has("DAT-6")).toBe(true);
  });

  test("an unknown zone or a bad value is flagged and ignored; the other entries and every status still hold", async () => {
    const manifest = await manifestWith({ XYZ: "off", DAT: "of", SIM: false, PRD: "off" });
    expect(manifest.problem).toBeNull();
    expect([...manifest.zonesOff]).toEqual(["PRD"]);
    expect(manifest.applied.size).toBe(CHECKS.length);
    expect(manifest.flags.map(describeFlag)).toEqual([
      "zones: XYZ is not a zita zone; it is ignored.",
      'zones: DAT is "of", not "on" or "off"; it is ignored and the zone stays on.',
      'zones: SIM is false, not "on" or "off"; it is ignored and the zone stays on.',
    ]);
    expect(manifestWarning(manifest)).toContain("3 zone entries ignored");
  });

  test("a zones section that is not an object is flagged and ignored", async () => {
    const manifest = await manifestWith(["PRD"]);
    expect(manifest.problem).toBeNull();
    expect(manifest.zonesOff.size).toBe(0);
    expect(manifest.flags.map(describeFlag)).toEqual(["zones is not an object of zone names; it is ignored and every zone is on."]);
  });

  test("a zone never turns on a check that is not applied", async () => {
    const dir = makeDir();
    write(dir, "checks.json", JSON.stringify({ checks: { ...allApplied(), "DAT-6": { status: "pending", reason: "later" } } }));
    const manifest = await readManifest(dir);
    const runs = runnable(manifest.applied, effectiveZones(manifest.zonesOff, [session("a", [["DAT", "on"]])]));
    expect(runs.has("DAT-6")).toBe(false);
    expect(runs.has("DAT-5")).toBe(true);
  });
});

describe("overrides over the repo default", () => {
  test("a session turns a zone off or on, both ways, and says so as the source", () => {
    const views = effectiveZones(new Set<Zone>(["PRD"]), [session("this session", [["PRD", "on"], ["DAT", "off"]])]);
    expect(stateOf(views, "PRD")).toMatchObject({ on: true, source: "session override (this session)" });
    expect(stateOf(views, "DAT")).toMatchObject({ on: false, source: "session override (this session)" });
    expect(stateOf(views, "TST")).toMatchObject({ on: true, source: "repo default" });
  });

  test("with several live sessions, a zone runs when any of them has it on", () => {
    const one = session("pi process 1", [["DAT", "off"], ["TST", "off"]]);
    const two = session("pi process 2", [["DAT", "off"]]);
    const views = effectiveZones(new Set<Zone>(["PRD"]), [one, two, session("pi process 3", [["PRD", "on"]])]);
    // Process 3 leaves DAT and TST at the repo default, on: the strictest result keeps them on.
    expect(stateOf(views, "DAT").on).toBe(true);
    expect(stateOf(views, "TST").on).toBe(true);
    expect(stateOf(views, "PRD")).toMatchObject({ on: true, source: "session override (pi process 3)" });
    const both = effectiveZones(new Set(), [one, two]);
    expect(stateOf(both, "DAT")).toMatchObject({ on: false, source: "session override (pi process 1, pi process 2)" });
    expect(stateOf(both, "TST").on).toBe(true);
  });
});
