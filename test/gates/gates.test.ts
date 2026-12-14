/**
 * Check seam: each gate's own logic on fake code, fake history and a fake
 * repo placed through pigen's role map. These are pigen's gate tests: an
 * error there is a finding here, and a report one too.
 */
import { describe, expect, test } from "vitest";
import type { Code } from "../../src/code-scans/code.ts";
import { reasonsToChangeGate } from "../../src/gates/des-15-reasons-to-change.ts";
import { hotspotsGate } from "../../src/gates/des-22-hotspots.ts";
import { redoneSoonGate } from "../../src/gates/des-23-redone-soon.ts";
import { hiddenCouplingGate } from "../../src/gates/fea-5-hidden-coupling.ts";
import type { History, HistoryGate } from "../../src/gates/history.ts";
import { renameHiddenNames } from "../../src/gates/tst-1-refactor-survival.ts";
import { GATES } from "../../src/gates/index.ts";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../../src/thresholds.ts";
import type { Repo } from "../../src/turn-end/repo.ts";
import { fakeCode } from "../code-scans/fake-code.ts";
import { fakeRepo } from "../turn-end/fake-repo.ts";

const NOW = new Date("2026-01-01T00:00:00Z");
const MS_PER_DAY = 86_400_000;
const daysBefore = (days: number) => new Date(NOW.getTime() - days * MS_PER_DAY);

/**
 * A history for tests. Each commit is the list of files it touched, newest
 * first, one day apart. Line ages are in days, one per line of the file.
 */
function fakeHistory(past: { commits?: readonly (readonly string[])[]; lineAgesInDays?: Readonly<Record<string, readonly number[]>> }): History {
  return {
    commits: (past.commits ?? []).map((files, index) => ({ time: daysBefore(index + 1), files })),
    now: NOW,
    lineTimes: (path) => (past.lineAgesInDays?.[path] ?? []).map(daysBefore),
  };
}

/** Runs a history gate as the runner does: each finding stamped with its check ID. */
function runGate(gate: HistoryGate, history: History, code: Code, repo: Repo, limits: Thresholds = DEFAULT_THRESHOLDS) {
  return gate.run(history, code, repo, limits).map((found) => ({ check: gate.id, ...found }));
}

describe("the gates", () => {
  test("are TST-1 and the history gates: the push-only gates are gone", () => {
    expect(GATES.map((gate) => gate.id)).toEqual(["TST-1", "FEA-5", "DES-15", "DES-22", "DES-23"]);
  });
});

describe("TST-1 renaming what a file keeps to itself", () => {
  function refactored(source: string): { text: string; renamed: number } {
    const [file] = fakeCode({ "apps/server/src/common/counter.ts": source }).files;
    if (file === undefined) throw new Error("the fixture file was not parsed");
    const renamed = renameHiddenNames(file);
    return { text: file.getFullText(), renamed };
  }

  test("renames functions and variables that are not exported, and every use of them", () => {
    expect(refactored("const STEP = 2;\nfunction double(value: number) { return value * STEP; }\nexport function quadruple(value: number) { return double(double(value)); }\n")).toEqual({
      renamed: 2,
      text: "const STEPRenamed = 2;\nfunction doubleRenamed(value: number) { return value * STEPRenamed; }\nexport function quadruple(value: number) { return doubleRenamed(doubleRenamed(value)); }\n",
    });
  });

  test("renames private members and leaves public ones alone", () => {
    expect(refactored("export class Counter {\n  private count = 0;\n  private bump() { this.count += 1; }\n  next() { this.bump(); return this.count; }\n}\n")).toEqual({
      renamed: 2,
      text: "export class Counter {\n  private countRenamed = 0;\n  private bumpRenamed() { this.countRenamed += 1; }\n  next() { this.bumpRenamed(); return this.countRenamed; }\n}\n",
    });
  });

  test("leaves a name alone when it is also the key of an object", () => {
    const source = "function start() { return 1; }\nexport const api = { start };\n";
    expect(refactored(source)).toEqual({ renamed: 0, text: source });
  });

  test("changes nothing in a file that exports everything it declares", () => {
    const source = "export const limit = 3;\nexport function capped(value: number) { return Math.min(value, limit); }\n";
    expect(refactored(source)).toEqual({ renamed: 0, text: source });
  });
});

describe("FEA-5 hidden coupling", () => {
  const PRICES = "apps/server/src/common/prices.ts";
  const LABELS = "apps/web/src/common/labels.ts";
  const TOTALS = "apps/server/src/common/totals.ts";

  test("reports a changed file whose usual partner was left alone, when no import links them", () => {
    const files = { [PRICES]: "export const price = 2;", [LABELS]: "export const label = 'two';" };
    const findings = runGate(
      hiddenCouplingGate,
      fakeHistory({ commits: [[PRICES, LABELS], [PRICES, LABELS], [PRICES, LABELS], [PRICES, LABELS], [PRICES]] }),
      fakeCode(files),
      fakeRepo({ base: { ...files, [PRICES]: "export const price = 1;" }, head: files }),
    );

    expect(findings).toMatchObject([
      {
        check: "FEA-5",
        file: PRICES,
        message: /^4 of the 5 commits that changed this file also changed apps\/web\/src\/common\/labels.ts, which this change leaves alone/,
      },
    ]);
  });

  test("says nothing when an import links the two files", () => {
    const files = { [PRICES]: 'import { rate } from "./totals";\nexport const price = rate;', [TOTALS]: "export const rate = 2;" };
    const together = [PRICES, TOTALS];
    const findings = runGate(
      hiddenCouplingGate,
      fakeHistory({ commits: [together, together, together, together] }),
      fakeCode(files),
      fakeRepo({ base: { ...files, [PRICES]: "export const price = 1;" }, head: files }),
    );

    expect(findings).toEqual([]);
  });

  test("says nothing when the partner changed too, or is only a rare companion", () => {
    const rare = "apps/web/src/common/rare.ts";
    const files = { [PRICES]: "export const price = 2;", [LABELS]: "export const label = 'two';", [rare]: "export const rare = 1;" };
    const together = [PRICES, LABELS];
    const findings = runGate(
      hiddenCouplingGate,
      fakeHistory({ commits: [together, together, together, together, [PRICES, rare]] }),
      fakeCode(files),
      fakeRepo({ base: { ...files, [PRICES]: "export const price = 1;", [LABELS]: "export const label = 'one';" }, head: files }),
    );

    expect(findings).toEqual([]);
  });
});

describe("DES-15 one reason to change", () => {
  const SHARED = "apps/web/src/common/toolbar.ts";
  const feature = (name: string) => `apps/web/src/features/${name}/${name}-atoms.ts`;

  test("reports shared code that past commits changed for three different features", () => {
    const findings = runGate(
      reasonsToChangeGate,
      fakeHistory({ commits: [[SHARED, feature("chat")], [SHARED, feature("files")], [SHARED, feature("health")]] }),
      fakeCode({}),
      fakeRepo({ base: { [SHARED]: "a" }, head: { [SHARED]: "b" } }),
    );

    expect(findings).toMatchObject([
      { check: "DES-15", file: SHARED, message: /^3 commits changed this file, alongside 3 different features \(chat, files, health\)/ },
    ]);
  });

  test("reads Python: shared code changed alongside three features", () => {
    const shared = "apps/server/src/common/store.py";
    const pyFeature = (name: string) => `apps/server/src/features/${name}/service.py`;
    const findings = runGate(
      reasonsToChangeGate,
      fakeHistory({ commits: [[shared, pyFeature("chat")], [shared, pyFeature("files")], [shared, pyFeature("health")]] }),
      fakeCode({}),
      fakeRepo({ base: { [shared]: "a" }, head: { [shared]: "b" } }),
    );

    expect(findings).toMatchObject([{ check: "DES-15", file: shared, message: /alongside 3 different features \(chat, files, health\)/ }]);
  });

  test("says nothing for two features, or for a file inside a feature", () => {
    const history = fakeHistory({ commits: [[SHARED, feature("chat"), feature("files")], [feature("chat"), feature("files"), feature("health")]] });
    const findings = runGate(
      reasonsToChangeGate,
      history,
      fakeCode({}),
      fakeRepo({ base: { [SHARED]: "a", [feature("chat")]: "a" }, head: { [SHARED]: "b", [feature("chat")]: "b" } }),
    );

    expect(findings).toEqual([]);
  });
});

describe("a repo's threshold overrides at the gates", () => {
  test("DES-22 reads a file as hot from the changes the repo asks for", () => {
    const HOT = "apps/server/src/common/router.ts";
    const branchy = "export function route(a: number) {\n  if (a > 1) { return 1; }\n  return a > 3 ? 3 : 4;\n}";
    const files = { [HOT]: `${branchy}\nexport const extra = 1;` };
    const history = fakeHistory({ commits: [[HOT], [HOT], [HOT]] });
    const repo = fakeRepo({ base: { [HOT]: branchy }, head: files });
    expect(runGate(hotspotsGate, history, fakeCode(files), repo)).toEqual([]);
    expect(runGate(hotspotsGate, history, fakeCode(files), repo, { ...DEFAULT_THRESHOLDS, "hotspot-changes-min": 3 })).toMatchObject([
      { check: "DES-22", file: HOT, message: /^hotspot #1: changed 3 times/ },
    ]);
  });
});

describe("DES-22 hotspots", () => {
  const HOT = "apps/server/src/common/router.ts";
  const CALM = "apps/server/src/common/clock.ts";
  const BRANCHY = "export function route(a: number) {\n  if (a > 1) { return 1; }\n  if (a > 2) { return 2; }\n  return a > 3 ? 3 : 4;\n}";
  const FIVE_CHANGES = [[HOT], [HOT], [HOT], [HOT], [HOT, CALM]];

  test("reports a change that makes a complex, often-changed file longer", () => {
    const files = { [HOT]: `${BRANCHY}\nexport const extra = 1;`, [CALM]: "export const now = 1;" };
    const findings = runGate(hotspotsGate, fakeHistory({ commits: FIVE_CHANGES }), fakeCode(files), fakeRepo({ base: { ...files, [HOT]: BRANCHY }, head: files }));

    expect(findings).toMatchObject([
      { check: "DES-22", file: HOT, message: /^hotspot #1: changed 5 times, complexity 4, and this change makes it 1 lines longer/ },
    ]);
  });

  test("says nothing when the hotspot shrinks, or the file that grows is rarely changed", () => {
    const files = { [HOT]: "export const route = 1;", [CALM]: "export const now = 1;\nexport const later = 2;" };
    const findings = runGate(
      hotspotsGate,
      fakeHistory({ commits: FIVE_CHANGES }),
      fakeCode(files),
      fakeRepo({ base: { [HOT]: BRANCHY, [CALM]: "export const now = 1;" }, head: files }),
    );

    expect(findings).toEqual([]);
  });
});

describe("DES-23 core code redone soon after", () => {
  const SHARED = "apps/server/src/common/store.ts";
  const OLD = ["one", "two", "three", "four", "five", "six"].join("\n");
  const NEW = ["1", "2", "3", "4", "5", "six"].join("\n");

  test("reports shared code whose young lines are rewritten", () => {
    const findings = runGate(
      redoneSoonGate,
      fakeHistory({ lineAgesInDays: { [SHARED]: [3, 3, 2, 9, 9, 200] } }),
      fakeCode({}),
      fakeRepo({ base: { [SHARED]: OLD }, head: { [SHARED]: NEW } }),
    );

    expect(findings).toMatchObject([
      { check: "DES-23", file: SHARED, message: /^this change rewrites 5 lines written less than 14 days ago \(the newest 2 days ago\)/ },
    ]);
  });

  test("reads Python: shared code whose young lines are rewritten", () => {
    const shared = "apps/server/src/common/store.py";
    const findings = runGate(
      redoneSoonGate,
      fakeHistory({ lineAgesInDays: { [shared]: [3, 3, 2, 9, 9, 200] } }),
      fakeCode({}),
      fakeRepo({ base: { [shared]: OLD }, head: { [shared]: NEW } }),
    );

    expect(findings).toMatchObject([{ check: "DES-23", file: shared, message: /^this change rewrites 5 lines/ }]);
  });

  test("says nothing when the rewritten lines are old, or the file is a feature's", () => {
    const inFeature = "apps/server/src/features/health/routes.ts";
    const findings = runGate(
      redoneSoonGate,
      fakeHistory({ lineAgesInDays: { [SHARED]: [3, 40, 40, 40, 40, 40], [inFeature]: [1, 1, 1, 1, 1, 1] } }),
      fakeCode({}),
      fakeRepo({ base: { [SHARED]: OLD, [inFeature]: OLD }, head: { [SHARED]: NEW, [inFeature]: NEW } }),
    );

    expect(findings).toEqual([]);
  });
});
