/**
 * Check seam: a finding's identity (check, file, subject hash). Each check's
 * finding keeps it when lines are inserted above, and loses it when what it
 * is about changes: the flagged code, the measured value or the named thing.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { CodeScan } from "../../src/code-scans/code.ts";
import { stateCardinalityScan } from "../../src/code-scans/scans/dat-1-state-cardinality.ts";
import { interfaceCostScan } from "../../src/code-scans/scans/des-2-interface-cost.ts";
import { passThroughClassesScan } from "../../src/code-scans/scans/des-3-pass-through-classes.ts";
import { passThroughValuesScan } from "../../src/code-scans/scans/des-4-pass-through-values.ts";
import { tooComplexToTestScan } from "../../src/code-scans/scans/tst-11-too-complex-to-test.ts";
import { smallTestsScan } from "../../src/code-scans/scans/tst-13-small-tests.ts";
import { outputsNotCallsScan } from "../../src/code-scans/scans/tst-14-outputs-not-calls.ts";
import { depths } from "../../src/gates/mutation.ts";
import { reuseWhatExistsCheck } from "../../src/judged/checks/sim-6-reuse-what-exists.ts";
import { loadRules } from "../../src/rules.ts";
import { emptyStack } from "../../src/stack.ts";
import { DEFAULT_THRESHOLDS } from "../../src/thresholds.ts";
import { vagueFileNamesCheck } from "../../src/turn-end/checks/des-20-vague-file-names.ts";
import { featureGrowthCheck } from "../../src/turn-end/checks/fea-10-feature-growth.ts";
import { featureWalls, readGraph } from "../../src/turn-end/checks/graph.ts";
import { readSecurity, securityFindings } from "../../src/turn-end/checks/prd-17-security.ts";
import { deadCode, readKnip } from "../../src/turn-end/checks/sim-1-dead-code.ts";
import { suppressionsAddedCheck } from "../../src/turn-end/checks/sim-4-suppressions-added.ts";
import { copyPaste } from "../../src/turn-end/checks/sim-5-copy-paste.ts";
import { failedTests } from "../../src/turn-end/checks/tests.ts";
import { frontDoorTestCheck } from "../../src/turn-end/checks/tst-10-front-door-test.ts";
import { weakenedSuiteCheck } from "../../src/turn-end/checks/tst-6-weakened-suite.ts";
import { domainHasUnitTestsCheck } from "../../src/turn-end/checks/tst-9-domain-has-unit-tests.ts";
import { runCodeChecks } from "../../src/turn-end/code-checks.ts";
import { identityOf, type Found, type Identity } from "../../src/turn-end/findings.ts";
import { layoutOf } from "../../src/turn-end/layout.ts";
import { fakeCode, pythonSettings } from "../code-scans/fake-code.ts";
import { makeDir, write } from "../helpers.ts";
import { fakeRepo, mapOf, pigen } from "./fake-repo.ts";

type Files = Readonly<Record<string, string>>;

/** Two lines written above the code. */
const above = (source: string) => `// a note\n// another\n${source}`;

const identities = (check: string, found: readonly Found[]): Identity[] => found.map((finding) => identityOf({ check, ...finding }));

/** A code scan's identities, with every file new. */
function scanned(scan: CodeScan, files: Files): Identity[] {
  return identities(scan.id, scan.run(fakeCode(files), fakeRepo({ head: files }), DEFAULT_THRESHOLDS));
}

/**
 * Runs `find` on the code, the code with lines above, and the changed code:
 * the first two give one identity, the third another.
 */
function holdsAndMoves(find: (source: string) => Identity[], source: string, changed: string): void {
  const [first] = find(source);
  expect(first).toBeDefined();
  expect(find(above(source))).toEqual([first]);
  expect(find(changed)).toHaveLength(1);
  expect(find(changed)).not.toEqual([first]);
}

describe("code scans", () => {
  test("DES-3 flags code: the class's first line", () => {
    const FILE = "apps/server/src/common/sessions.ts";
    const forwarding = (name: string) =>
      `export class ${name} {\n  constructor(private store: Map<string, string>) {}\n  find(id: string) { return this.store.get(id); }\n  remove(id: string) { this.store.delete(id); }\n}`;
    holdsAndMoves((source) => scanned(passThroughClassesScan, { [FILE]: source }), forwarding("Sessions"), forwarding("SessionStore"));
  });

  test("DES-3 keeps the class's identity when a method inside it changes or the class is reindented", () => {
    const FILE = "apps/server/src/common/sessions.ts";
    const source = "export class Sessions {\n  constructor(private store: Map<string, string>) {}\n  find(id: string) { return this.store.get(id); }\n  remove(id: string) { this.store.delete(id); }\n}";
    const edited = source.replace("this.store.delete(id);", "this.store.delete(id.trim());").replace("export class Sessions {", "export  class Sessions  {");
    expect(scanned(passThroughClassesScan, { [FILE]: edited })).toEqual(scanned(passThroughClassesScan, { [FILE]: source }));
  });

  test("TST-11 measures a function: its name and complexity", () => {
    const FILE = "apps/server/src/features/sessions/actions/start-session.ts";
    const imports = 'import { a, b, c } from "@/common/things";\n';
    const tangled = `export function start(x: number, y: number) {\n  if (x > 1) { a(); }\n  if (y > 1) { b(); }\n  for (const i of [x, y]) { if (i > 2 && x > y) { c(); } }\n  return x > y ? 1 : 2;\n}`;
    const find = (source: string) => scanned(tooComplexToTestScan, { [FILE]: `${imports}${source}` });
    holdsAndMoves(find, tangled, tangled.replace("return x > y ? 1 : 2;", "if (x === y) { a(); }\n  return x > y ? 1 : 2;"));
  });

  test("TST-13 measures a test: its title and length", () => {
    const FILE = "apps/server/src/features/health/health.test.ts";
    const setup = Array.from({ length: 9 }, (_, index) => `  const value${String(index)} = ${String(index)};`).join("\n");
    const long = `it("works", () => {\n${setup}\n  expect(value0).toBe(0);\n});`;
    holdsAndMoves((source) => scanned(smallTestsScan, { [FILE]: source }), long, long.replace('it("works"', 'it("still works"'));
  });

  test("DAT-1 measures a type: its name and the combinations it allows", () => {
    const PANEL = "apps/web/src/features/panel/Panel.tsx";
    const state = 'export interface PanelState {\n  open: boolean;\n  pinned: boolean;\n  mode: "list" | "grid";\n}';
    holdsAndMoves((source) => scanned(stateCardinalityScan, { [PANEL]: source }), state, state.replace("pinned: boolean;", "pinned: boolean;\n  busy: boolean;"));
  });

  test("DES-4 tells apart the same parameter handed on by two functions of one file", () => {
    const chain = (name: string) =>
      `export function ${name}(title: string, locale: string) { return ${name}Section(title, locale); }\nfunction ${name}Section(heading: string, locale: string) { return ${name}Line(heading.trim(), locale); }\nfunction ${name}Line(text: string, locale: string) { return ${name}Format(text, locale); }\nfunction ${name}Format(text: string, locale: string) { return text.toLocaleUpperCase(locale); }`;
    const found = scanned(passThroughValuesScan, { "apps/server/src/common/report.ts": `${chain("build")}\n${chain("print")}` });
    expect(found).toHaveLength(2);
    expect(found[0]).not.toEqual(found[1]);
  });

  test("TST-14 measures a test file: its assertions on calls", () => {
    const FILE = "apps/server/src/features/health/health.test.ts";
    const source = 'it("works", async () => {\n  expect(run(1)).toBe(2);\n  expect(send).toHaveBeenCalledTimes(1);\n});';
    holdsAndMoves((text) => scanned(outputsNotCallsScan, { [FILE]: text }), source, source.replace("expect(run(1)).toBe(2);", "expect(stop).toHaveBeenCalled();"));
  });

  test("DES-2 measures a file: its interface cost", () => {
    const CLOCK = "apps/server/src/common/clock.ts";
    const before = "export function now(): Date { return new Date(0); }";
    const after = `${before}\nexport function format(date: Date, utc: boolean): string { return String(date) + utc; }`;
    const find = (source: string) => identities("DES-2", interfaceCostScan.run(fakeCode({ [CLOCK]: source }), fakeRepo({ base: { [CLOCK]: before }, head: { [CLOCK]: source } }), DEFAULT_THRESHOLDS));
    holdsAndMoves(find, after, `${after}\nexport const zone = "utc";`);
  });
});

describe("a Python finding", () => {
  test("TST-11 on Python keeps its identity below inserted lines, and loses it when the function's complexity changes", () => {
    const FILE = "api/app/start.py";
    const map = mapOf([{ name: "api", root: "api", roles: { core: { include: ["app/**"] }, test: { include: ["tests/**"] } } }]);
    const imports = "from app.things import a, b, c\n";
    const tangled = "def start(x, y):\n    if x > 1:\n        a()\n    if y > 1:\n        b()\n    for i in [x, y]:\n        if i > 2 and x > y:\n            c()\n    return 1 if x > y else 2\n";
    const find = (source: string) => {
      const files = { [FILE]: `${imports}${source}` };
      return identities("TST-11", tooComplexToTestScan.run(fakeCode(files, pythonSettings(map), layoutOf(map)), fakeRepo({ head: files }), DEFAULT_THRESHOLDS));
    };
    const [first] = find(tangled);
    expect(first).toBeDefined();
    expect(find(`# a note\n# another\n${tangled}`)).toEqual([first]);
    expect(find(tangled.replace("    return 1", "    if x == y:\n        a()\n    return 1"))).not.toEqual([first]);
  });
});

describe("rules at a gate", () => {
  test("a rule's finding is its flagged code, wherever the line moves", async () => {
    const root = makeDir("zita-identity-");
    write(
      root,
      ".zita/rules/casts.yml",
      "id: no-blind-casts\ncheck: DAT-6\nroles: [domain]\nlanguage: TypeScript\nmessage: Parse instead.\nrule:\n  kind: as_expression\nfixtures:\n  invalid:\n    - const user = input as User;\n  valid:\n    - const user = parse(input);\n",
    );
    const { rules } = await loadRules(join(root, ".zita"));
    const roles = mapOf([{ name: "app", root: ".", roles: { domain: { include: ["src/**"] } } }]);
    const find = async (source: string) => {
      const run = await runCodeChecks(fakeRepo({ head: { "src/user.ts": source } }), roles, { rules, lint: [], ruff: null, lintOff: [], types: { kind: "not applied" }, stack: emptyStack(join(root, ".zita")), thresholds: DEFAULT_THRESHOLDS });
      return run.findings.map(identityOf);
    };
    const [first] = await find("const user = input as User;");
    expect(first).toBeDefined();
    expect(await find(above("const user = input as User;"))).toEqual([first]);
    expect(await find("const user = input as Admin;")).not.toEqual([first]);
  });
});

describe("git checks", () => {
  test("FEA-10 measures a feature: its lines", () => {
    const FILE = "apps/web/src/features/health/HealthStatus.tsx";
    const find = (head: string) => identities("FEA-10", featureGrowthCheck.run(fakeRepo({ base: { [FILE]: "a\nb" }, head: { [FILE]: head } }), pigen()));
    expect(find("a\nb\nc")).toHaveLength(1);
    expect(find("a\nb\nc")).toEqual(find("c\na\nb"));
    expect(find("a\nb\nc\nd")).not.toEqual(find("a\nb\nc"));
  });

  test("DES-20 and TST-10 name what they are about: the file, the project and feature", () => {
    const vague = (path: string) => identities("DES-20", vagueFileNamesCheck.run(fakeRepo({ head: { [path]: "x" } }), pigen()));
    expect(vague("apps/web/src/common/utils.ts")).toEqual(identities("DES-20", vagueFileNamesCheck.run(fakeRepo({ head: { "apps/web/src/common/utils.ts": "// more\nx" } }), pigen())));
    expect(vague("apps/web/src/common/utils.ts")).not.toEqual(vague("apps/web/src/common/helpers.ts"));
    const frontDoor = (feature: string) =>
      identities("TST-10", frontDoorTestCheck.run(fakeRepo({ head: { [`apps/server/src/features/${feature}/routes.ts`]: "" } }), pigen()));
    expect(frontDoor("health")).toHaveLength(1);
    expect(frontDoor("health")).not.toEqual(frontDoor("billing"));
  });

  test("SIM-4 flags code: the added line with the suppression", () => {
    const FILE = "apps/server/src/common/clock.ts";
    const find = (source: string) => identities("SIM-4", suppressionsAddedCheck.run(fakeRepo({ head: { [FILE]: source } }), pigen()));
    holdsAndMoves(find, "// @ts-expect-error the library is wrong\nconst x = 1;", "// @ts-expect-error the types lie\nconst x = 1;");
  });

  test("TST-6 flags code: the line that switches a test off", () => {
    const FILE = "apps/server/src/features/health/health.test.ts";
    const find = (source: string) => identities("TST-6", weakenedSuiteCheck.run(fakeRepo({ head: { [FILE]: source } }), pigen()));
    holdsAndMoves(find, 'it.skip("works", () => {});', 'it.skip("still works", () => {});');
  });

  test("TST-9 names the function with no test", () => {
    const DOMAIN = "apps/server/src/features/sessions/domain/rules.ts";
    const find = (source: string) => identities("TST-9", domainHasUnitTestsCheck.run(fakeRepo({ head: { [DOMAIN]: source } }), pigen()));
    holdsAndMoves(find, "export function canStart() { return true; }", "export function canResume() { return true; }");
  });
});

describe("tool checks and gates", () => {
  test("BLD-2 names the failed test, not its message", () => {
    const failed = (name: string, message: string) =>
      identities(
        "BLD-2",
        failedTests([{ file: "a.test.ts", name, seconds: null, status: "failed", failure: message, wholeFile: false }]),
      );
    expect(failed("clock stops", "expected 1 at line 9")).toEqual(failed("clock stops", "expected 1 at line 12"));
    expect(failed("clock stops", "x")).not.toEqual(failed("clock ticks", "x"));
  });

  test("DES-1 measures a module: its depth", () => {
    const FILE = "apps/server/src/common/limits.ts";
    const report = (statuses: string[]) => ({ files: { [FILE]: { mutants: statuses.map((status, index) => ({ mutatorName: "x", status, location: { start: { line: index + 1, column: 1 } } })) } } });
    expect(identities("DES-1", depths(report(["Killed", "Survived"]), new Map([[FILE, 1]])))).toEqual(identities("DES-1", depths(report(["Survived", "Killed"]), new Map([[FILE, 1]]))));
    expect(identities("DES-1", depths(report(["Killed", "Killed"]), new Map([[FILE, 1]])))).not.toEqual(identities("DES-1", depths(report(["Killed"]), new Map([[FILE, 1]]))));
  });

  test("FEA-1 names the import: from and to", () => {
    const wall = (to: string) =>
      identities("FEA-1", featureWalls(readGraph(JSON.stringify({ modules: [{ source: "apps/server/src/features/health/routes.ts", dependencies: [{ resolved: to }] }] })), pigen()));
    expect(wall("apps/server/src/features/session/routes.ts")).toHaveLength(1);
    expect(wall("apps/server/src/features/session/routes.ts")).not.toEqual(wall("apps/server/src/features/billing/routes.ts"));
  });


  test("SIM-5 names both files and the copied code, not where the copies start", () => {
    const copy = (start: number, fragment: string) => ({
      firstFile: { name: "apps/server/src/common/a.ts", start: 1 },
      secondFile: { name: "apps/server/src/common/b.ts", start },
      lines: 6,
      fragment,
    });
    const find = (start: number, fragment: string) => identities("SIM-5", copyPaste([copy(start, fragment)], pigen()));
    expect(find(12, "const total = a * b;\nreturn total;")).toEqual(find(3, "const total  =  a * b;\n  return total;"));
    expect(find(3, "const total = a * b;\nreturn total;")).not.toEqual(find(3, "const total = a + b;\nreturn total;"));
  });

  test("PRD-17 names the rule and the matched code, not its line", () => {
    const result = (line: number, lines: string) => ({ check_id: "js.eval", path: "apps/server/src/app/main.ts", start: { line }, extra: { message: "eval", severity: "ERROR", lines } });
    const find = (line: number, lines: string) => identities("PRD-17", securityFindings(readSecurity(JSON.stringify({ results: [result(line, lines)] })), () => null));
    expect(find(3, "eval(input)")).toEqual(find(30, "  eval( input )"));
    expect(find(3, "eval(input)")).not.toEqual(find(3, "eval(other)"));
    // With no code in the report, the matched line is read from the file.
    const unquoted = readSecurity(JSON.stringify({ results: [{ check_id: "js.eval", path: "apps/server/src/app/main.ts", start: { line: 3 }, extra: { message: "eval", severity: "ERROR" } }] }));
    const read = (text: string) => identities("PRD-17", securityFindings(unquoted, () => text));
    expect(read("a\nb\neval(input)")).toEqual(find(3, "eval(input)"));
  });

  test("SIM-1 names the kind and the name knip reports, not its line", () => {
    const find = (line: number, name: string) =>
      identities("SIM-1", deadCode(readKnip(JSON.stringify({ issues: [{ file: "apps/server/src/common/clock.ts", exports: [{ name, line }] }] }))));
    expect(find(3, "now")).toEqual(find(9, "now"));
    expect(find(3, "now")).not.toEqual(find(3, "later"));
    const asType = identities("SIM-1", deadCode(readKnip(JSON.stringify({ issues: [{ file: "apps/server/src/common/clock.ts", types: [{ name: "now", line: 3 }] }] }))));
    expect(asType).not.toEqual(find(3, "now"));
  });
});

describe("judged checks", () => {
  test("SIM-6 names the new function and the one it may repeat", () => {
    const EXISTING = "apps/web/src/common/elapsed.ts";
    const CHANGED = "apps/web/src/features/chat/chat-atoms.ts";
    const OLD = "export function elapsedLabel(seconds: number) { return seconds * 1000; }";
    const find = (source: string) => {
      const files = { [EXISTING]: OLD, [CHANGED]: source };
      const candidates = reuseWhatExistsCheck.candidates(fakeCode(files), fakeRepo({ base: { [EXISTING]: OLD }, head: files }), DEFAULT_THRESHOLDS);
      return candidates.map((candidate) => identityOf({ check: "SIM-6", ...candidate }));
    };
    holdsAndMoves(
      find,
      "export function formatElapsed(seconds: number) { return seconds * 1e3; }",
      "export function elapsedLabels(seconds: number) { return seconds * 1e3; }",
    );
  });
});
