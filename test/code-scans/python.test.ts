/**
 * Check seam: the scans ported onto the code model, run on fake Python code,
 * and the runners and `/zita status` on a repo with a Python project. The
 * same scans on fake TypeScript are in `scans.test.ts` and the judged and
 * push-gate tests.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { measured } from "../../src/turn-end/findings.ts";
import type { Code, CodeScan } from "../../src/code-scans/code.ts";
import { loadCode } from "../../src/code-scans/code.ts";
import { pythonProjects } from "../../src/code-scans/python.ts";
import { readPython } from "../../src/code-scans/read-python.ts";
import { CODE_SCANS, runCodeScans } from "../../src/code-scans/run.ts";
import { tooComplexToTestScan } from "../../src/code-scans/scans/tst-11-too-complex-to-test.ts";
import { smallTestsScan } from "../../src/code-scans/scans/tst-13-small-tests.ts";
import { outputsNotCallsScan } from "../../src/code-scans/scans/tst-14-outputs-not-calls.ts";
import { describeEvidence, gatherEvidence } from "../../src/check-evidence.ts";
import { codeSettings } from "../../src/config.ts";
import { parseStack, readStack, UNSET_PROJECT } from "../../src/stack.ts";
import { withStack } from "../../src/code-scans/stack.ts";
import { hotspotsGate } from "../../src/gates/des-22-hotspots.ts";
import { zitaWith } from "../../src/index.ts";
import { reuseWhatExistsCheck } from "../../src/judged/checks/sim-6-reuse-what-exists.ts";
import { runJudgedChecks } from "../../src/judged/run.ts";
import { readRoleMap, type RoleMap } from "../../src/roles.ts";
import { DEFAULT_THRESHOLDS } from "../../src/thresholds.ts";
import { layoutOf } from "../../src/turn-end/layout.ts";
import type { Repo } from "../../src/turn-end/repo.ts";
import { checkChange } from "../../src/turn-end/check-change.ts";
import { failedFinding } from "../../src/turn-end/run.ts";
import { loadExtension, makeContext, makeDir, makeRepo, write } from "../helpers.ts";
import { fakeRepo, mapOf } from "../turn-end/fake-repo.ts";
import { fakeCode, PYTHON_STACK, pythonSettings } from "./fake-code.ts";

beforeEach(() => {
  vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  return () => vi.unstubAllEnvs();
});

type Files = Readonly<Record<string, string>>;

const NO_NAMES = codeSettings(null);
/** A Python backend: `api/app/**` is core code, `api/tests/**` its tests. */
const API_MAP = mapOf([{ name: "api", root: "api", roles: { core: { include: ["app/**"] }, platform: { include: ["lib/**"] }, test: { include: ["tests/**"] } } }]);
const API = layoutOf(API_MAP);
const PYTHON = pythonSettings(API_MAP);

/** Nine statements of setup: one more than a test may run before its first assertion. */
const SETUP = Array.from({ length: 9 }, (_, index) => `    value${String(index)} = ${String(index)}`).join("\n");

const python = (files: Files): Code => fakeCode(files, PYTHON, API);

function run(scan: CodeScan, files: Files, base: Files = {}) {
  return scan.run(python(files), fakeRepo({ base, head: files }), DEFAULT_THRESHOLDS).map((found) => ({ check: scan.id, ...found }));
}

describe("the Python reader's memory", () => {
  test("reads a file once while its text stays the same, and again once it changes", () => {
    const idioms = PYTHON.python?.idioms;
    if (idioms === undefined) throw new Error("the fixture stack names no Python idioms");
    const first = readPython("api/app/memo.py", "def one():\n    return 1\n", idioms);
    expect(readPython("api/app/memo.py", "def one():\n    return 1\n", idioms)).toBe(first);
    const changed = readPython("api/app/memo.py", "def one():\n    return 1\n\ndef two():\n    return 2\n", idioms);
    expect(changed.functions.map((fn) => fn.name)).toEqual(["one", "two"]);
  });
});

describe("what the Python reader reads, through the scans", () => {
  const FILE = "api/app/pick.py";
  /** TST-11 with no floor on complexity or imports: every function is reported with its counts. */
  const counts = (source: string) =>
    tooComplexToTestScan
      .run(python({ [FILE]: source }), fakeRepo({ head: { [FILE]: source } }), { ...DEFAULT_THRESHOLDS, "complex-function-complexity-min": 0, "complex-function-imports-min": 0 })
      .map((found) => found.message.split(". ")[0]);

  test("counts each place a function can branch, a guarded case once, and not `case _`", () => {
    const source = [
      "def pick(a, b):",
      "    if a and b:",
      "        return 1",
      "    elif a or b:",
      "        return 2",
      "    for x in a:",
      "        pass",
      "    while b:",
      "        pass",
      "    try:",
      "        pass",
      "    except ValueError:",
      "        pass",
      "    match a:",
      "        case 1:",
      "            pass",
      "        case 2 if b:",
      "            pass",
      "        case _:",
      "            pass",
      "    return [x for x in a if x] if b else None",
    ].join("\n");
    // if, and, elif, or, for, while, except, case 1, case 2, comprehension for and if, `if … else`.
    expect(counts(source)).toEqual(["pick has complexity 13 and works with 0 imports ()"]);
  });

  test("counts the names a function uses that the file imports by name, not whole modules or names for types only", () => {
    const source = [
      "import os",
      "import a.b as ab",
      "from m import x, y as z",
      "from typing import TYPE_CHECKING",
      "if TYPE_CHECKING:",
      "    from t import T",
      "else:",
      "    from t import U",
      "def use(value: T):",
      "    return os.path.join(ab.c, x, z, U)",
    ].join("\n");
    expect(counts(source)).toEqual(["use has complexity 1 and works with 3 imports (x, z, U)"]);
  });
});

describe("TST-14 on Python", () => {
  test("counts what each assertion of a changed test file checks: outputs, values read back and calls", () => {
    const source = [
      "def test_run(send):",
      "    assert run(1) == 2",
      "    result = load()",
      "    assert result == []",
      "    assert not send.called",
      "    send.assert_called_once_with(1)",
      "    with pytest.raises(ValueError):",
      "        run(-1)",
      "",
      "class TestRun(unittest.TestCase):",
      "    def test_more(self):",
      "        self.assertEqual(run(2), 3)",
      "        self.assertTrue(self.ok)",
    ].join("\n");
    expect(run(outputsNotCallsScan, { "api/tests/test_run.py": source })).toEqual([
      {
        check: "TST-14",
        blocking: false,
        file: "api/tests/test_run.py",
        line: 1,
        subject: measured("api/tests/test_run.py", 2),
        // A `pytest.raises` checks a value, as `expect(() => …).toThrow()` does.
        message: "7 assertions: 2 on outputs, 3 on values read back, 2 on calls",
        fix: "testing › Fake only what you don't own",
      },
    ]);
  });

  test("places the finding where the code starts, after leading comments, in both languages", () => {
    const files = { "api/tests/test_run.py": "# Runs.\n\ndef test_run():\n    assert run(1) == 2\n" };
    expect(run(outputsNotCallsScan, files)).toMatchObject([{ line: 3 }]);
    const ts = { "apps/server/src/features/health/health.test.ts": "// Health.\n\nit(\"works\", () => {\n  expect(run(1)).toBe(2);\n});" };
    expect(outputsNotCallsScan.run(fakeCode(ts), fakeRepo({ head: ts }), DEFAULT_THRESHOLDS)).toMatchObject([{ line: 3 }]);
  });

  test("says nothing about an unchanged test file, or one with no assertion", () => {
    const files = { "api/tests/test_run.py": "def test_run():\n    assert run(1) == 2\n", "api/tests/test_empty.py": "def test_nothing():\n    run(1)\n" };
    expect(run(outputsNotCallsScan, files, { "api/tests/test_run.py": files["api/tests/test_run.py"] })).toEqual([]);
  });
});

describe("TST-13 on Python", () => {

  test("reports a changed test that needs a lot of setup, at the top level or in a class", () => {
    const files = { "api/tests/test_health.py": `def test_works():\n${SETUP}\n    assert value0 == 0\n\nclass TestHealth:\n    def test_more(self):\n${SETUP.replaceAll("\n", "\n    ").replace(/^/, "    ")}\n        self.assertEqual(value0, 0)\n` };
    expect(run(smallTestsScan, files)).toMatchObject([
      { check: "TST-13", blocking: false, file: "api/tests/test_health.py", line: 1, message: /^this test is 11 lines with 9 statements before its first assertion/ },
      { check: "TST-13", line: 14, message: /^this test is 11 lines with 9 statements before its first assertion/ },
    ]);
  });

  test("says nothing about a short test, and counts a `with pytest.raises`, with or without `as`, as an assertion", () => {
    const after = Array.from({ length: 8 }, (_, index) => `    after${String(index)} = ${String(index)}`).join("\n");
    const raises = (clause: string) => ({ "api/tests/test_health.py": `def test_works():\n    value = 1\n    with pytest.raises(ValueError)${clause}:\n        run(value)\n${after}\n` });
    expect(run(smallTestsScan, { "api/tests/test_health.py": "def test_works():\n    value = 1\n    assert value == 1\n" })).toEqual([]);
    expect(run(smallTestsScan, raises(""))).toEqual([]);
    expect(run(smallTestsScan, raises(" as caught"))).toEqual([]);
  });

  test("does not read a function nested in a test as a test of its own", () => {
    const files = { "api/tests/test_health.py": `def test_works():\n    def test_helper():\n${SETUP.replaceAll("\n", "\n    ").replace(/^/, "    ")}\n    assert test_helper() is None\n` };
    // The helper alone would be flagged: nine statements and no assertion.
    expect(run(smallTestsScan, files)).toEqual([]);
  });
});

describe("TST-11 on Python", () => {
  const FILE = "api/app/start.py";
  const IMPORTS = "from app.things import a, b, c\n";

  test("reports a changed function that both decides and coordinates", () => {
    const tangled = `${IMPORTS}def start(x, y):\n    if x > 1:\n        a()\n    if y > 1:\n        b()\n    for i in [x, y]:\n        if i > 2 and x > y:\n            c()\n    return 1 if x > y else 2\n`;
    expect(run(tooComplexToTestScan, { [FILE]: tangled })).toMatchObject([
      { check: "TST-11", blocking: false, file: FILE, line: 2, message: /^start has complexity 7 and works with 3 imports \(a, b, c\)/ },
    ]);
  });

  test("leaves out names imported for types only, and functions that only decide or only coordinate", () => {
    const typed = `from typing import TYPE_CHECKING\nfrom app.things import a, b\nif TYPE_CHECKING:\n    from app.things import C\ndef start(x: C, y):\n    if x > 1:\n        a()\n    if y > 1:\n        b()\n    while x and y:\n        pass\n    return 1 if x > y else 2\n`;
    const simple = `${IMPORTS}def decide(x, y):\n    if x > 1:\n        return 1\n    if y > 1:\n        return 2\n    if x > y and y > 0:\n        return 3\n    return 4 if x > 5 else 5\n\ndef coordinate():\n    a(); b(); c()\n`;
    expect(run(tooComplexToTestScan, { [FILE]: typed })).toEqual([]);
    expect(run(tooComplexToTestScan, { [FILE]: simple })).toEqual([]);
  });
});

describe("DES-22 on Python", () => {
  test("reports a change that makes a complex, often changed Python file longer", () => {
    const HOT = "api/app/router.py";
    const branchy = "def route(a):\n    if a > 1:\n        return 1\n    return 3 if a > 3 else 4\n";
    const files = { [HOT]: `${branchy}extra = 1\n` };
    const history = { commits: [[HOT], [HOT], [HOT], [HOT], [HOT]].map((touched) => ({ time: new Date(0), files: touched })), now: new Date(0), lineTimes: () => [] };
    const repo = fakeRepo({ base: { [HOT]: branchy }, head: files });
    expect(hotspotsGate.run(history, python(files), repo, DEFAULT_THRESHOLDS)).toMatchObject([
      { file: HOT, message: /^hotspot #1: changed 5 times, complexity 3, and this change makes it 1 lines longer/ },
    ]);
  });
});

describe("SIM-6 on Python", () => {
  const EXISTING = "api/lib/elapsed.py";
  const CHANGED = "api/app/chat.py";
  const OLD = "def elapsed_label(seconds):\n    return seconds * 1000\n";

  test("reads a decorated function and a lambda assigned at the top level, as they are written", () => {
    const old = "elapsed_label = lambda seconds: seconds * 1000\n";
    const files = { [EXISTING]: old, [CHANGED]: "@cache\ndef format_elapsed(seconds):\n    def inner():\n        pass\n    return seconds * 1e3\n" };
    const found = reuseWhatExistsCheck.candidates(python(files), fakeRepo({ base: { [EXISTING]: old }, head: files }), DEFAULT_THRESHOLDS);
    expect(found).toMatchObject([{ file: CHANGED, line: 1, summary: "format_elapsed is new, and elapsed_label in api/lib/elapsed.py has a similar name" }]);
    expect(found[0]?.evidence).toBe(
      "New function, in api/app/chat.py:\n@cache\ndef format_elapsed(seconds):\n    def inner():\n        pass\n    return seconds * 1e3\n\nExisting function, in api/lib/elapsed.py:\nelapsed_label = lambda seconds: seconds * 1000",
    );
  });

  test("pairs a new function with the existing one whose name is closest, and shows both", () => {
    const files = { [EXISTING]: OLD, [CHANGED]: "TITLE = 1\n\ndef format_elapsed(seconds):\n    return seconds * 1e3\n" };
    const repo: Repo = fakeRepo({ base: { [EXISTING]: OLD, [CHANGED]: "TITLE = 1\n" }, head: files });
    const found = reuseWhatExistsCheck.candidates(python(files), repo, DEFAULT_THRESHOLDS);
    expect(found).toMatchObject([{ file: CHANGED, line: 3, summary: "format_elapsed is new, and elapsed_label in api/lib/elapsed.py has a similar name" }]);
    expect(found[0]?.evidence).toBe(
      "New function, in api/app/chat.py:\ndef format_elapsed(seconds):\n    return seconds * 1e3\n\nExisting function, in api/lib/elapsed.py:\ndef elapsed_label(seconds):\n    return seconds * 1000",
    );
  });
});

/** The Python fixture's stack, with a project `web` in TypeScript, read with the `tsconfig.json` at its root. */
const WEB_AND_API_STACK = JSON.stringify({
  ...(JSON.parse(PYTHON_STACK) as Record<string, unknown>),
  projects: { web: { language: "typescript", typeConfig: "tsconfig.json" }, api: { language: "python" } },
});

/** The code settings the stack of the repo at `root` gives. */
const stackSettings = async (root: string, roles: RoleMap) => withStack(NO_NAMES, await readStack(join(root, ".zita"), roles), roles);

/** A repo with a TypeScript project `web` and a Python project `api`, its stack the Python fixture's with `web` added. */
async function webAndApi(): Promise<{ root: string; roles: RoleMap; files: string[] }> {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/stack.json", WEB_AND_API_STACK);
  write(
    root,
    ".zita/roles.json",
    JSON.stringify({
      projects: [
        { name: "web", root: "web", roles: { core: { include: ["src/**"] }, test: { include: ["**/*.test.ts"] } } },
        { name: "api", root: "api", roles: { core: { include: ["app/**"] }, test: { include: ["tests/**"] } } },
      ],
    }),
  );
  write(root, "web/tsconfig.json", JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }));
  write(root, "web/src/clock.ts", "export const now = 1;\n");
  write(root, "api/app/clock.py", "def now():\n    return 1\n");
  write(root, "api/tests/test_clock.py", `def test_now():\n${SETUP}\n    assert now() == 1\n`);
  return { root, roles: await readRoleMap(join(root, ".zita")), files: ["web/src/clock.ts", "api/app/clock.py", "api/tests/test_clock.py"] };
}

const onDisk = (root: string, files: readonly string[]) => fakeRepo({ head: Object.fromEntries(files.map((path) => [path, readFileSync(join(root, path), "utf8")])) });

describe("running on a repo with a Python project", () => {
  test("a project is Python when the stack says so, and nothing is guessed without it", async () => {
    const { roles } = await webAndApi();
    expect(pythonProjects(pythonSettings(roles))).toEqual(["api"]);
    expect(pythonProjects(NO_NAMES)).toEqual([]);
  });

  test("the stack flags and ignores a bad entry, and keeps the rest", async () => {
    const { roles } = await webAndApi();
    const stack = parseStack(
      JSON.stringify({ version: 1, projects: { api: { language: "python" }, web: { language: "cobol" }, gone: { language: "python" } }, code: { testCalls: ["test"], raisesCalls: "pytest.raises", other: [] } }),
      roles,
    );
    expect(stack.projects).toEqual(
      new Map([
        ["api", { ...UNSET_PROJECT, language: "python" }],
        ["web", UNSET_PROJECT],
      ]),
    );
    expect(stack.code).toEqual({ testCalls: ["test"] });
    expect(stack.flags).toEqual([
      "projects.web.language: must be typescript or python",
      "projects.gone: no project of that name in roles.json",
      "code.raisesCalls: must be a list of names",
      "code.other: not a setting zita knows",
    ]);
    expect(parseStack("[", roles).problem).toMatch(/^not valid JSON/);
  });

  test("reads the Python files of a Python project into the model beside the TypeScript", async () => {
    const { root, roles, files } = await webAndApi();
    const code = loadCode(root, [...files, "loose.py"], layoutOf(roles), await stackSettings(root, roles));
    expect(code.model.map((file) => `${file.language} ${file.path}`)).toEqual(["typescript web/src/clock.ts", "python api/app/clock.py", "python api/tests/test_clock.py"]);
    // Each language is read only where the stack names it: the Python fixture's stack names no TypeScript project.
    expect(loadCode(root, files, layoutOf(roles), pythonSettings(roles)).model.map((file) => file.path)).toEqual(["api/app/clock.py", "api/tests/test_clock.py"]);
    expect(loadCode(root, files, layoutOf(roles), NO_NAMES).model).toEqual([]);
  });

  test("runs the scans that read Python on it, and names the ones that skip it", async () => {
    const { root, roles, files } = await webAndApi();
    const run = runCodeScans(onDisk(root, files), roles, new Set(["TST-13", "DES-3"]), await stackSettings(root, roles), failedFinding);

    expect(run.ran).toEqual(["DES-3", "TST-13"]);
    expect(run.notTypeScript).toEqual({ projects: [], checks: [] });
    expect(run.notReadInPython).toEqual({ projects: ["api"], checks: ["DES-3"] });
    expect(run.findings).toMatchObject([{ check: "TST-13", file: "api/tests/test_clock.py", line: 1 }]);
  });

  test("with only Python projects, runs only the scans that read Python", async () => {
    const root = makeRepo();
    write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "api", root: ".", roles: { core: { include: ["app/**"] } } }] }));
    const roles = await readRoleMap(join(root, ".zita"));
    const settings = pythonSettings(roles);

    const run = runCodeScans(fakeRepo({ head: {} }), roles, new Set(CODE_SCANS.map((scan) => scan.id)), settings, failedFinding, () => python({}));

    expect(run.ran).toEqual(["TST-11"]);
    expect(run.notReadInPython?.checks).toEqual(CODE_SCANS.map((scan) => scan.id).filter((id) => !["TST-11", "TST-13", "TST-14"].includes(id)));
    const judged = await runJudgedChecks(fakeRepo({ head: {} }), roles, new Set(["SIM-6", "DES-13"]), settings, { judge: { ask: () => Promise.reject(new Error("no")) }, judgements: { get: () => null, set: () => undefined } }, failedFinding, () => python({}));
    expect(judged.ran).toEqual(["SIM-6"]);
    expect(judged.notReadInPython).toEqual({ projects: ["api"], checks: ["DES-13"] });
  });
});

describe("a gate on a repo with a Python project", () => {
  test("reads .zita/stack.json: with it the Python tests are judged, without it they are not", async () => {
    const { root } = await webAndApi();
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "TST-13": { status: "applied" } } }));
    execFileSync("git", ["-C", root, "add", "-A"]);
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
    write(root, "api/tests/test_more.py", `def test_more():\n${SETUP}\n    assert True\n`);
    const check = async () => (await checkChange(root, join(root, ".zita"), "commit", { stateDir: makeDir("zita-state-") }))?.run;

    expect((await check())?.findings).toMatchObject([{ check: "TST-13", file: "api/tests/test_more.py", line: 1 }]);
    rmSync(join(root, ".zita/stack.json"));
    const without = await check();
    expect(without?.findings).toEqual([]);
    expect(without?.notTypeScript).toEqual({ projects: ["web", "api"], checks: ["TST-13"] });
  });
});

describe("/zita status with a Python project", () => {
  test("says which applied checks are not read in Python yet, per row and in all", async () => {
    const { root } = await webAndApi();
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "DES-3": { status: "applied" }, "TST-13": { status: "applied" }, "SIM-6": { status: "applied" } } }));
    const { commands } = loadExtension(zitaWith({ reviewers: [] }));
    const ctx = makeContext(root);
    await commands.get("zita")!("status", ctx);
    const text = ctx.notifications[0]!.message;
    const row = (id: string) => text.split("\n").find((line) => line.startsWith(`${id} `))!.split(/ {2,}/).at(-1);

    expect(row("DES-3")).toBe("code scan (blocks; off in api: not read in Python yet)");
    expect(row("TST-13")).toBe("code scan (does not block)");
    expect(row("SIM-6")).toBe("judged check, turn end (does not block)");
    expect(text).toContain(
      "Python (projects.<project>.language in .zita/stack.json): api. The checks that read Python are TST-14, TST-13, TST-11, DES-22, SIM-6; these applied checks are not read in Python yet, so they skip its Python files: DES-3.",
    );
    expect(text).not.toContain("Not read as TypeScript");
  });

  test("without a stack, reads no Python and says what is not set; a bad entry is flagged and ignored", async () => {
    const { root } = await webAndApi();
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "TST-13": { status: "applied" } } }));
    const status = async () => {
      const { commands } = loadExtension(zitaWith({ reviewers: [] }));
      const ctx = makeContext(root);
      await commands.get("zita")!("status", ctx);
      return ctx.notifications[0]!.message;
    };

    rmSync(join(root, ".zita/stack.json"));
    const unset = await status();
    expect(unset).toContain(
      "Python: no project is read as Python. not set in .zita/stack.json: projects.<project>.language (run the stack stage of /zita align-harness), for web, api.",
    );
    expect(unset).toContain("code scan (off: not set in .zita/stack.json: projects.web.language, projects.api.language)");

    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { api: { language: "python", runner: 1 } }, code: { testCalls: ["test"] } }));
    const partly = await status();
    expect(partly).toContain("- projects.api.runner: not a setting zita knows: ignored");
    expect(partly).toContain(
      "The checks that read Python find nothing these name: not set in .zita/stack.json: code.assertCalls, code.callAssertions, code.callRecords, code.raisesCalls (run the stack stage of /zita align-harness).",
    );
  });

  test("the evidence for a code scan says where it is not read in Python yet", async () => {
    const roles = mapOf([
      { name: "web", root: "web", roles: { core: { include: ["**"] } } },
      { name: "api", root: "api", roles: { core: { include: ["**"] } } },
    ]);
    const stackOf = (web: unknown) => parseStack(JSON.stringify({ version: 1, projects: { web, api: { language: "python" } } }), roles);
    const where = { roles, reviewers: null, rules: null, lint: null, unavailable: new Map(), stack: stackOf({ language: "typescript", typeConfig: "tsconfig.json" }) };
    const evidence = (id: string) => describeEvidence(gatherEvidence(where).find((entry) => entry.check.id === id)!);
    expect(evidence("DES-6")).toBe("code scan (can run); the code scan skips api: not read in Python yet");
    expect(evidence("TST-11")).toBe("code scan (can run)");
    expect(evidence("TST-13")).toBe("code scan (off: role not mapped (needs test))");
    expect(describeEvidence(gatherEvidence({ ...where, stack: stackOf({}) }).find((entry) => entry.check.id === "DES-6")!)).toBe(
      "code scan (off: not read in Python yet)",
    );
  });
});
