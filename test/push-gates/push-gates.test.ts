/**
 * Check seam: each push gate's own logic on fake code, fake history and a fake
 * repo placed through pigen's role map. These are pigen's gate tests: an
 * error there is a finding here, and a report one too.
 * The parts that run tools (Stryker, vitest, tsc) on a copy of the tree are
 * driven through the command seam in `test/push-gates-command.test.ts`.
 */
import { describe, expect, test } from "vitest";
import { measured } from "../../src/turn-end/findings.ts";
import type { Code } from "../../src/code-scans/code.ts";
import { reasonsToChangeGate } from "../../src/gates/des-15-reasons-to-change.ts";
import { hotspotsGate } from "../../src/gates/des-22-hotspots.ts";
import { redoneSoonGate } from "../../src/gates/des-23-redone-soon.ts";
import { readTypeErrors, unplugFeature } from "../../src/gates/fea-4-delete-the-feature.ts";
import { hiddenCouplingGate } from "../../src/gates/fea-5-hidden-coupling.ts";
import type { History, HistoryGate } from "../../src/gates/history.ts";
import { depths, missedBugs, mutationTargets, withoutStyling } from "../../src/gates/mutation.ts";
import { renameHiddenNames } from "../../src/gates/tst-1-refactor-survival.ts";
import { flakyTests } from "../../src/gates/tst-21-flaky-tests.ts";
import { GATES } from "../../src/gates/index.ts";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../../src/thresholds.ts";
import type { Repo } from "../../src/turn-end/repo.ts";
import { checksOf } from "../../src/turn-end/run.ts";
import { fakeCode } from "../code-scans/fake-code.ts";
import { fakeRepo } from "../turn-end/fake-repo.ts";

const MIN_SCORE = DEFAULT_THRESHOLDS["planted-bugs-caught-share-min"];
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

describe("where the gates run", () => {
  const runsAt = (id: string) => (["turn-end", "commit", "push"] as const).filter((stage) => checksOf(stage).some((check) => check.id === id));

  test("TST-1 and the history gates run at turn end and push, the other gates at push only, and none at commit", () => {
    const ids = GATES.map((gate) => gate.id);
    expect(ids).toEqual(["FEA-4", "TST-1", "TST-21", "TST-7", "DES-1", "FEA-5", "DES-15", "DES-22", "DES-23"]);
    expect(Object.fromEntries(ids.map((id) => [id, runsAt(id)]))).toEqual({
      "FEA-4": ["push"],
      "TST-1": ["turn-end", "push"],
      "TST-21": ["push"],
      "TST-7": ["push"],
      "DES-1": ["push"],
      "FEA-5": ["turn-end", "push"],
      "DES-15": ["turn-end", "push"],
      "DES-22": ["turn-end", "push"],
      "DES-23": ["turn-end", "push"],
    });
  });
});

describe("TST-7 would a bug make a test fail", () => {
  const FILE = "apps/server/src/common/limits.ts";
  const mutant = (line: number, status: string, replacement = ">=") => ({
    mutatorName: "EqualityOperator",
    replacement,
    status,
    location: { start: { line, column: 1 } },
  });

  test("reports the bugs planted in the new lines no test notices, when too few are caught", () => {
    const report = { files: { [FILE]: { mutants: [mutant(2, "Killed"), mutant(3, "Survived"), mutant(4, "NoCoverage", "false"), mutant(9, "Survived")] } } };

    expect(missedBugs(report, new Map([[FILE, new Set([2, 3, 4])]]), MIN_SCORE)).toEqual([
      {
        subject: measured(FILE, 2),
        file: FILE,
        message:
          "2 of the 3 bugs planted in the new lines break no test (33% caught, 80% needed): line 3 EqualityOperator → `>=`; line 4 EqualityOperator → `false`. Add the case whose expected value each one changes",
        fix: "testing › A test must be able to fail",
      },
    ]);
  });

  test("when most of them are caught, the finding is minor: it never blocks", () => {
    const report = { files: { [FILE]: { mutants: [1, 2, 3, 4].map((line) => mutant(line, "Killed")).concat(mutant(5, "Survived")) } } };

    expect(missedBugs(report, new Map([[FILE, new Set([1, 2, 3, 4, 5])]]), MIN_SCORE)).toMatchObject([{ minor: true }]);
  });

  test("says nothing when every planted bug is caught, or the missed ones sit in old lines", () => {
    const report = { files: { [FILE]: { mutants: [mutant(2, "Killed"), mutant(9, "Survived")] } } };

    expect(missedBugs(report, new Map([[FILE, new Set([2])]]), MIN_SCORE)).toEqual([]);
  });

  test("leaves styling alone: drops the bugs planted in a class name or a style value, and keeps the rest", () => {
    const path = "packages/catalog/src/components/row.tsx";
    const source = [
      'import type { CSSProperties } from "react";',
      "export function weightStyle(weight: number | undefined): CSSProperties {",
      "  return weight === undefined ? {} : { flexGrow: weight };",
      "}",
      "export const Row = ({ gap, label }: { gap: string; label: string }) => (",
      '  <div className={gap ?? "gap-2"} style={weightStyle(1)} aria-label={label ?? "row"}>',
      "    {label}",
      "  </div>",
      ");",
    ].join("\n");
    const [file] = fakeCode({ [path]: source }).files;
    const at = (line: number, column: number) => ({ mutatorName: "StringLiteral", status: "Survived", location: { start: { line, column } } });
    const report = { files: { [path]: { mutants: [at(3, 10), at(6, 19), at(6, 42), at(6, 70), at(7, 5)] } } };

    expect(withoutStyling(report, (wanted) => (wanted === path ? file : undefined), new Set(["cn"])).files[path]?.mutants).toEqual([at(6, 70), at(7, 5)]);
  });

  test("a call the repo names as building a class name is styling too", () => {
    const path = "packages/catalog/src/components/row.tsx";
    const source = 'export const row = (wide: boolean) => cn("row", wide ? "w-full" : "w-auto");\n';
    const [file] = fakeCode({ [path]: source }).files;
    const report = { files: { [path]: { mutants: [{ mutatorName: "StringLiteral", status: "Survived", location: { start: { line: 1, column: 46 } } }] } } };

    expect(withoutStyling(report, () => file, new Set(["cn"])).files[path]?.mutants).toEqual([]);
    expect(withoutStyling(report, () => file, new Set()).files[path]?.mutants).toHaveLength(1);
  });

  test("plants bugs in changed core and platform code, never in a feature, an adapter, a registry or a test", () => {
    const files = {
      "apps/server/src/common/limits.ts": "export const limit = (n: number) => n > 3;\n",
      "apps/server/src/session/store.ts": "export const store = (n: number) => n + 1;\n",
      "apps/server/src/session/adapters/disk.ts": "export const disk = (n: number) => n + 1;\n",
      "apps/server/src/features/chat/send.ts": "export const send = (n: number) => n + 1;\n",
      "apps/server/src/app/create-app.ts": "export const app = (n: number) => n + 1;\n",
      "apps/server/src/common/limits.test.ts": "export const t = 1;\n",
      "apps/server/src/common/old.ts": "export const old = 1;\n",
    };
    const { "apps/server/src/common/old.ts": old, ...changed } = files;
    const code = fakeCode(files);

    const targets = mutationTargets(code, fakeRepo({ base: { "apps/server/src/common/old.ts": old }, head: { ...changed, "apps/server/src/common/old.ts": old } }));

    expect(targets.map((file) => code.pathOf(file))).toEqual(["apps/server/src/common/limits.ts", "apps/server/src/session/store.ts"]);
  });
});

describe("DES-1 lots of work, small interface", () => {
  test("reports the bugs caught through a module's interface against what that interface costs", () => {
    const FILE = "apps/server/src/common/limits.ts";
    const mutant = (line: number, status: string) => ({ mutatorName: "EqualityOperator", status, location: { start: { line, column: 1 } } });
    const report = { files: { [FILE]: { mutants: [mutant(1, "Killed"), mutant(2, "Killed"), mutant(3, "Timeout"), mutant(4, "Survived")] } } };

    expect(depths(report, new Map([[FILE, 2]]))).toEqual([
      { subject: measured(FILE, 1.5), file: FILE, message: "depth 1.5: tests catch 3 planted bugs through an interface that costs 2", fix: "deep-modules › Depth" },
    ]);
  });
});

describe("FEA-4 unplugging a feature from the registries", () => {
  const SERVER = "apps/server/src/app/create-app.ts";
  const WEB = "apps/web/src/app/routes/index.tsx";
  /** The feature's own files, so the registry's imports resolve to files the role map places in it. */
  const HEALTH = {
    "apps/server/src/features/health/routes.ts": "export const healthRoutes = (deps?: object) => deps;\n",
    "apps/web/src/features/health/HealthStatus.tsx": "export const HealthStatus = () => null;\nexport const healthPanel = 1;\nexport function startHealth() {}\n",
    "apps/server/src/features/chat/routes.ts": "export const chatRoutes = (deps?: object) => deps;\n",
  };

  function textAfterUnplugging(path: string, source: string): string | undefined {
    const code = fakeCode({ ...HEALTH, [path]: source });
    unplugFeature(code, "health");
    // Removing an import can leave an empty line behind, which changes nothing.
    return code.files.find((file) => code.pathOf(file) === path)?.getFullText().replaceAll(/\n+/g, "\n");
  }

  test("removes the import and the chained call that mounted the feature", () => {
    const text = textAfterUnplugging(
      SERVER,
      'import { Hono } from "hono";\nimport { chatRoutes } from "@/features/chat/routes";\nimport { healthRoutes } from "@/features/health/routes";\nexport function createApp(deps: object) {\n  return new Hono().route("/health", healthRoutes(deps)).route("/chat", chatRoutes(deps));\n}\n',
    );

    expect(text).toBe(
      'import { Hono } from "hono";\nimport { chatRoutes } from "@/features/chat/routes";\nexport function createApp(deps: object) {\n  return new Hono().route("/chat", chatRoutes(deps));\n}\n',
    );
  });

  test("removes a JSX child, a list entry and a statement", () => {
    const text = textAfterUnplugging(
      WEB,
      'import { HealthStatus, healthPanel, startHealth } from "@/features/health/HealthStatus";\nstartHealth();\nexport const panels = [healthPanel, "other"];\nexport const page = <div><h1>pigen</h1><HealthStatus /></div>;\n',
    );

    expect(text).toBe('export const panels = ["other"];\nexport const page = <div><h1>pigen</h1>{null}</div>;\n');
  });

  test("leaves a use it cannot remove as one line, so the build breaks there", () => {
    const text = textAfterUnplugging(SERVER, 'import { healthRoutes } from "@/features/health/routes";\nconst health = healthRoutes();\nexport const app = [health];\n');

    expect(text).toBe("const health = healthRoutes();\nexport const app = [health];\n");
  });

  test("touches nothing outside the registries", () => {
    const path = "apps/server/src/common/links.ts";
    const source = 'import { healthRoutes } from "@/features/health/routes";\nexport const links = [healthRoutes];\n';

    expect(textAfterUnplugging(path, source)).toBe(source);
  });

  test("reads the errors tsc prints", () => {
    expect(readTypeErrors("src/app.ts(3,7): error TS2304: Cannot find name 'health'.\nerror TS5058: The specified path does not exist.\nnoise\n")).toEqual([
      "src/app.ts:3 Cannot find name 'health'. [TS2304]",
      "The specified path does not exist. [TS5058]",
    ]);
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

describe("TST-21 no flaky tests", () => {
  const FILE = "apps/server/src/common/clock.test.ts";
  const outcome = (name: string, status: "passed" | "failed") => ({ file: FILE, name, status, failure: "expected 1 to be 2" });

  test("flags a test that passed in one run and failed in another", () => {
    const runs = [
      [outcome("clock ticks", "passed"), outcome("clock stops", "passed")],
      [outcome("clock ticks", "failed"), outcome("clock stops", "passed")],
      [outcome("clock ticks", "passed"), outcome("clock stops", "passed")],
    ];

    expect(flakyTests(runs)).toMatchObject([{ file: FILE, message: /^this test passed 2 times and failed 1 times on the same code: clock ticks/ }]);
  });

  test("says nothing about a test that always fails: that is a failure, not a flake", () => {
    expect(flakyTests([[outcome("clock ticks", "failed")], [outcome("clock ticks", "failed")]])).toEqual([]);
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
  test("TST-7 is minor above the share of caught bugs the repo asks for", () => {
    const FILE = "apps/server/src/common/limits.ts";
    const at = (line: number, status: string) => ({ mutatorName: "EqualityOperator", replacement: ">=", status, location: { start: { line, column: 1 } } });
    const report = { files: { [FILE]: { mutants: [at(1, "Killed"), at(2, "Killed"), at(3, "Killed"), at(4, "Survived")] } } };
    const added = new Map([[FILE, new Set([1, 2, 3, 4])]]);
    expect(missedBugs(report, added, MIN_SCORE)).toMatchObject([{ message: /\(75% caught, 80% needed\)/ }]);
    expect(missedBugs(report, added, 0.7)).toMatchObject([{ minor: true, message: /\(75% caught, 70% needed\)/ }]);
  });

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
