/**
 * Check seam: each tool-backed check fed a canned tool report and a fake
 * repo, read through pigen's role map. These are pigen's tests for the same
 * scans, with its folder rules replaced by roles.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, test } from "vitest";
import { SKILLS } from "../../src/skills.ts";
import { featureWalls, layerWalls, platformWalls, readGraph, sharedTooEarly, type Graph } from "../../src/turn-end/checks/graph.ts";
import { leakFindings, readLeaks } from "../../src/turn-end/checks/prd-13-secrets.ts";
import { readSecurity, securityFindings } from "../../src/turn-end/checks/prd-17-security.ts";
import { deadCode, readKnip } from "../../src/turn-end/checks/sim-1-dead-code.ts";
import { copyPaste, copyScope, readCopies } from "../../src/turn-end/checks/sim-5-copy-paste.ts";
import { changedCode, failedTests, testTimings, uncoveredNewLines } from "../../src/turn-end/checks/tests.ts";
import { isSourceFile } from "../../src/turn-end/report.ts";
import { readJUnit, readLcov } from "../../src/turn-end/test-reports.ts";
import { emptyStack, parseStack, UNSET_PROJECT, type ProjectTests, type Stack } from "../../src/stack.ts";
import { flaggedCode, measured, named, subjectKey, type Found } from "../../src/turn-end/findings.ts";
import { runChecks, TURN_END_CHECKS } from "../../src/turn-end/run.ts";
import { inScanScope } from "../../src/turn-end/toolbox.ts";
import { linesUnreachableByDesign } from "../../src/turn-end/unreachable.ts";
import { makeDir, write } from "../helpers.ts";
import { fakeRepo, mapOf, pigen, pigenMap } from "./fake-repo.ts";
import { fakeTools } from "./fake-tools.ts";

const CLOCK = "apps/web/src/common/clock.ts";
/** zita's own folder, where its bundled tools are installed. */
const ZITA = join(import.meta.dirname, "..", "..");
const checksOf = (...ids: string[]) => TURN_END_CHECKS.filter((check) => ids.includes(check.id));

/** A JUnit XML report of `cases`, each `[classname, name, failure?]`, as vitest writes one. */
function junit(cases: readonly (readonly [string, string, (string | undefined)?, number?])[]): string {
  const body = cases
    .map(([classname, name, failure, time = 0.001]) =>
      failure === undefined
        ? `<testcase classname="${classname}" name="${name}" time="${String(time)}"></testcase>`
        : `<testcase classname="${classname}" name="${name}" time="${String(time)}"><failure message="${failure}" type="AssertionError">stack</failure></testcase>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" ?><testsuites name="vitest tests"><testsuite name="suite">${body}</testsuite></testsuites>`;
}

/** An LCOV report: per file, the hits of each line. */
function lcov(files: Readonly<Record<string, Readonly<Record<number, number>>>>): string {
  return Object.entries(files)
    .map(([file, lines]) => [`SF:${file}`, ...Object.entries(lines).map(([line, hits]) => `DA:${line},${String(hits)}`), "end_of_record"].join("\n"))
    .join("\n");
}


describe("the test reports", () => {
  test("reads each test case of a JUnit report, its file from the repo's files, and the first line of each failure", () => {
    const text = [
      '<?xml version="1.0" encoding="utf-8"?>',
      "<testsuites><!-- a comment --><testsuite name=\"pytest\">",
      '<testcase classname="tests.test_clock" name="test_ticks" time="0.002"><failure message="assert 1 == 2&#10; +  where 1 = tick()">def test_ticks():</failure></testcase>',
      '<testcase classname="tests.test_clock.TestClock" name="test_ok" time="0.000" />',
      '<testcase classname="tests.test_clock" name="test_later" time="0"><skipped message="later"/></testcase>',
      '<testcase classname="" name="tests.test_broken" time="0.000"><error message="collection failure"><![CDATA[ImportError <here>]]></error></testcase>',
      '<testcase classname="src/a.test.ts" name="a &gt; b &amp; c" time="0.5"/>',
      '<testcase classname="b.test.ts" name="a > b" time="0.1"/>',
      "</testsuite></testsuites>",
    ].join("\n");
    const files = ["tests/test_clock.py", "tests/test_broken.py", "src/a.test.ts", "b.ts"];

    expect(readJUnit("pytest", text, files, "/repo")).toEqual([
      { file: "tests/test_clock.py", name: "test_ticks", seconds: 0.002, status: "failed", failure: "assert 1 == 2", wholeFile: false },
      { file: "tests/test_clock.py", name: "test_ok", seconds: 0, status: "passed" },
      { file: "tests/test_clock.py", name: "test_later", seconds: 0, status: "skipped" },
      { file: "tests/test_broken.py", name: "tests.test_broken", seconds: 0, status: "failed", failure: "collection failure", wholeFile: true },
      { file: "src/a.test.ts", name: "a > b & c", seconds: 0.5, status: "passed" },
      // A `>` inside an attribute does not end the tag; a file name is never read as a module name.
      { file: null, name: "a > b", seconds: 0.1, status: "passed" },
    ]);
  });

  test("reads a test's file named from a folder above the one the runner ran in, as a runner given a root above it writes it", () => {
    const text = [
      "<testsuites>",
      '<testsuite name="src/components/a.test.tsx"><testcase classname="src/components/a.test.tsx" name="a" time="0.1"/></testsuite>',
      '<testsuite name="other/b.test.tsx"><testcase classname="other/b.test.tsx" name="b" time="0.1"/></testsuite>',
      "</testsuites>",
    ].join("\n");

    // The runner ran in /repo/frontend/src, with its root at /repo/frontend: the files are named from there.
    expect(readJUnit("vitest", text, ["components/a.test.tsx", "b.test.tsx"], "/repo/frontend/src").map((test) => test.file)).toEqual([
      "components/a.test.tsx",
      // A file above the folder the runner ran in is not its project's.
      null,
    ]);
  });

  test("reads a coverage report's files named from a folder above the one the runner ran in", () => {
    const text = ["SF:src/components/a.ts", "DA:1,2", "end_of_record", "SF:other.ts", "DA:1,1", "end_of_record"].join("\n");

    // A name that is none of the files is kept as it reads, as before.
    expect([...readLcov("vitest", text, "/repo/frontend/src", ["components/a.ts"]).keys()]).toEqual(["components/a.ts", "other.ts"]);
  });

  test("a report that is not JUnit XML throws, so the check says it did not run", () => {
    expect(() => readJUnit("vitest", "{}", [], "/repo")).toThrow(/^vitest's report is not a JUnit report/);
    expect(() => readJUnit("vitest", "<testsuites><testsuite>", [], "/repo")).toThrow(/^vitest did not write the JUnit XML report this check reads \(<testsuite> is never closed\)/);
  });

  test("reads the hits of each line of an LCOV report, relative to where the runner ran", () => {
    const text = "TN:\nSF:/repo/src/a.ts\nFN:1,a\nDA:2,1\nDA:5,0\nend_of_record\nSF:app/clock.py\nDA:1,1\nDA:6,0,abc\nend_of_record\nSF:/elsewhere/b.ts\nDA:1,0\nend_of_record\n";
    expect(readLcov("pytest", text, "/repo")).toEqual(
      new Map([
        ["src/a.ts", new Map([[2, 1], [5, 0]])],
        ["app/clock.py", new Map([[1, 1], [6, 0]])],
      ]),
    );
    expect(() => readLcov("pytest", "{\"total\": 1}", "/repo")).toThrow(/^pytest did not write the LCOV report this check reads: line 1/);
  });
});

describe("BLD-2 the affected tests pass", () => {
  test("turns each failed test into a finding with its first failure line, and a file that does not load into one finding", () => {
    const cases = readJUnit(
      "vitest",
      [
        "<testsuites>",
        '<testsuite name="apps/web/src/common/broken.test.ts"><testcase classname="apps/web/src/common/broken.test.ts" name="apps/web/src/common/broken.test.ts" time="0"><failure message="Cannot find module &apos;./gone&apos;" type="Error">x</failure></testcase></testsuite>',
        '<testsuite name="apps/web/src/common/clock.test.ts">',
        '<testcase classname="apps/web/src/common/clock.test.ts" name="clock &gt; ticks" time="0.001"></testcase>',
        '<testcase classname="apps/web/src/common/clock.test.ts" name="clock &gt; stops" time="0.001"><failure message="expected 1 to be 2" type="AssertionError">x</failure></testcase>',
        "</testsuite></testsuites>",
      ].join(""),
      ["apps/web/src/common/clock.test.ts", "apps/web/src/common/broken.test.ts"],
      "/repo",
    );

    expect(failedTests(cases)).toEqual([
      {
        subject: named("the file failed to run"),
        message: "this test file failed to run: Error: Cannot find module './gone'",
        file: "apps/web/src/common/broken.test.ts",
        fix: "quality-check › Fixing, not passing",
      },
      {
        subject: named("clock > stops"),
        message: "test failed: clock > stops. AssertionError: expected 1 to be 2",
        file: "apps/web/src/common/clock.test.ts",
        fix: "quality-check › Fixing, not passing",
      },
    ]);
  });

  test("runs nothing when the change touches no code", () => {
    expect(changedCode(fakeRepo({ head: { "README.md": "x", "apps/web/src/a.css": "x" } }))).toEqual([]);
  });

  test("knows no generated file by its name: one that reaches the change is code, and only the role map's unread list keeps it out", () => {
    expect(changedCode(fakeRepo({ head: { "apps/web/src/a.gen.ts": "x", "api/models.gen.py": "x" } }))).toEqual(["apps/web/src/a.gen.ts"]);
    expect(isSourceFile("api/models.gen.py")).toBe(true);
  });
});

/** A stack whose projects of pigen's role map run `tests`. */
function stackOf(tests: Readonly<Record<string, ProjectTests>>): Stack {
  return stackWith(tests, []);
}

/** The same, each project listing `installed`: null when it does not say where its packages are installed. */
function stackWith(tests: Readonly<Record<string, ProjectTests>>, installed: readonly string[] | null): Stack {
  return { ...emptyStack("/no-zita"), problem: null, projects: new Map(Object.entries(tests).map(([name, project]) => [name, { ...UNSET_PROJECT, tests: project, installed }])) };
}
const reportsOf = (args: readonly string[]) => dirname(args.find((arg) => arg.startsWith("--junit="))!.slice("--junit=".length));

describe("the repo's test commands", () => {
  const PY = "apps/server/src/common/clock.py";
  const PY_TEST = "apps/server/src/common/test_clock.py";
  /** pytest with coverage.py, as a Python project gives it: no related tests, so the full suite at push only. */
  const PYTEST: ProjectTests = { command: ["bin/pytest", "--junit={junit}", "--cov", "--cov-report=lcov:{lcov}"], shuffle: ["-p", "randomly"] };
  /** vitest, as a TypeScript project gives it: the related tests at turn end and push. */
  const VITEST: ProjectTests = {
    command: ["bin/vitest", "run", "--reporter=junit", "--outputFile.junit={junit}"],
    related: ["bin/vitest", "related", "--run", "{changed}", "--passWithNoTests", "--reporter=junit", "--junit={junit}", "--coverage.enabled", "--lcov={lcov}"],
    shuffle: ["--sequence.shuffle"],
  };

  /** A repo with fake test programs in each of pigen's project roots. */
  function stackRepo(): string {
    const root = makeDir("zita-command-");
    for (const project of ["apps/server/src", "apps/web/src"])
      for (const program of ["bin/pytest", "bin/vitest", "bin/test"]) chmodSync(write(root, `${project}/${program}`, "#!/bin/sh\n"), 0o755);
    return root;
  }

  test("a project with related tests runs them at turn end from its root, with the changed files under it that play a role, shuffled when TST-20 applies", async () => {
    const root = stackRepo();
    const repo = fakeRepo({ base: { [CLOCK]: "a" }, head: { [CLOCK]: "b", "apps/web/README.md": "x", "apps/web/src/gone.ts": "", [PY]: "x" } });
    const tools = fakeTools({
      roles: pigenMap(),
      base: root,
      stack: stackOf({ web: VITEST }),
      applied: ["BLD-2", "TST-8", "TST-19", "TST-20"],
      exec: (call) => {
        write(reportsOf(call.args), "junit.xml", junit([["common/a.test.ts", "a", undefined, 0.003]]));
        write(reportsOf(call.args), "lcov.info", lcov({ "common/clock.ts": { 1: 1 } }));
      },
    });

    const run = await runChecks(repo, tools, checksOf("BLD-2", "TST-8", "TST-19"));

    expect(run.ran).toEqual(["BLD-2", "TST-8", "TST-19"]);
    expect(run.findings).toEqual([{ check: "TST-19", blocking: false, subject: named("test timings"), message: "1 tests ran in 3 ms; slowest: a (3 ms)" }]);
    // One run serves the three checks.
    expect(tools.calls).toHaveLength(1);
    const [call] = tools.calls;
    expect(call).toMatchObject({ file: join(root, "apps/web/src/bin/vitest"), cwd: join(root, "apps/web/src") });
    const reports = reportsOf(call!.args);
    expect(call!.args).toEqual([
      "related", "--run", "common/clock.ts", "gone.ts", "--passWithNoTests", "--reporter=junit", `--junit=${reports}/junit.xml`, "--coverage.enabled", `--lcov=${reports}/lcov.info`,
      "--sequence.shuffle",
    ]);
  });

  test("{changedAbsolute} gives the same changed files as absolute paths, for a runner rooted in another folder than the project's", async () => {
    const root = stackRepo();
    const repo = fakeRepo({ base: { [CLOCK]: "a" }, head: { [CLOCK]: "b", "apps/web/README.md": "x", [PY]: "x" } });
    const related = ["bin/vitest", "related", "--run", "--root", "..", "{changedAbsolute}", "--reporter=junit", "--junit={junit}"];
    const tools = fakeTools({
      roles: pigenMap(),
      base: root,
      stack: stackOf({ web: { command: ["bin/vitest", "run", "--junit={junit}"], related } }),
      applied: ["BLD-2"],
      exec: (call) => void write(reportsOf(call.args), "junit.xml", junit([["common/a.test.ts", "a"]])),
    });

    expect((await runChecks(repo, tools, checksOf("BLD-2"))).ran).toEqual(["BLD-2"]);
    const [call] = tools.calls;
    // The command still runs from the project's root; only the files' paths differ.
    expect(call).toMatchObject({ cwd: join(root, "apps/web/src") });
    expect(call!.args).toEqual(["related", "--run", "--root", "..", join(root, CLOCK), "--reporter=junit", `--junit=${reportsOf(call!.args)}/junit.xml`]);

    // With no changed file under its root, it runs nothing, as with {changed}.
    const none = fakeTools({ roles: pigenMap(), base: root, stack: stackOf({ web: { command: ["bin/vitest", "run", "--junit={junit}"], related } }), applied: ["BLD-2"] });
    await runChecks(fakeRepo({ head: { [PY]: "x" } }), none, checksOf("BLD-2"));
    expect(none.calls).toEqual([]);
  });

  test("related takes {changed} or {changedAbsolute}, each a whole argument; the full suite, a program and shuffle take neither", () => {
    const flagsOf = (tests: object) => parseStack(JSON.stringify({ version: 1, projects: { web: { tests } } }), pigenMap()).flags;
    const command = ["bin/vitest", "run", "--junit={junit}"];
    expect(flagsOf({ command, related: ["bin/vitest", "related", "{changedAbsolute}", "--junit={junit}"] })).toEqual([]);
    expect(flagsOf({ command, related: ["bin/vitest", "related", "{changed}", "--junit={junit}"] })).toEqual([]);
    expect(flagsOf({ command, related: ["bin/vitest", "related", "--junit={junit}"] })).toEqual([
      "projects.web.tests: related: related must take the changed files, {changed} or {changedAbsolute}",
    ]);
    expect(flagsOf({ command, related: ["bin/vitest", "--files={changedAbsolute}", "--junit={junit}"] })).toEqual([
      "projects.web.tests: related: {changedAbsolute} must be a whole argument: it stands for several files; related: related must take the changed files, {changed} or {changedAbsolute}",
    ]);
    expect(flagsOf({ command, related: ["bin/vitest", "{changed}", "{changedAbsolute}", "--junit={junit}"] })).toEqual([
      "projects.web.tests: related: related takes {changed} or {changedAbsolute}, not both: each stands for the same files",
    ]);
    expect(flagsOf({ command: [...command, "{changedAbsolute}"] })).toEqual(["projects.web.tests: command: the full suite takes no {changedAbsolute}: put that in related"]);
    expect(flagsOf({ command: ["{changedAbsolute}", "--junit={junit}"] })).toEqual([expect.stringContaining("the program, the first item, takes no placeholder")]);
    expect(flagsOf({ command, shuffle: ["{changedAbsolute}"] })).toEqual(["projects.web.tests: shuffle: the shuffle arguments take no placeholder"]);
  });

  test("a project with no related tests runs nothing at turn end, and its full suite at push; both read JUnit and LCOV back to the repo's paths", async () => {
    const root = stackRepo();
    const repo = fakeRepo({ base: { [PY]: "def tick():\n    return 1\n" }, head: { [PY]: "def tick():\n    return 1\n\n\ndef tock():\n    return 2\n", [PY_TEST]: "x" } });
    const make = (stage: "turn-end" | "push") =>
      fakeTools({
        roles: pigenMap(),
        base: root,
        stage,
        stack: stackOf({ server: PYTEST }),
        applied: ["BLD-2", "TST-8", "TST-19"],
        exec: (call) => {
          write(reportsOf(call.args), "junit.xml", junit([["common.test_clock", "test_ticks", "assert 1 == 2"]]));
          write(reportsOf(call.args), "lcov.info", lcov({ "common/clock.py": { 1: 1, 2: 1, 5: 1, 6: 0 } }));
        },
      });
    const checks = checksOf("BLD-2", "TST-8", "TST-19");

    const turnEnd = make("turn-end");
    expect(await runChecks(repo, turnEnd, checks)).toMatchObject({ ran: [], unavailable: [], findings: [] });
    expect(turnEnd.calls).toEqual([]);

    const push = make("push");
    expect((await runChecks(repo, push, checks)).findings).toEqual([
      { check: "BLD-2", blocking: false, subject: named("test_ticks"), message: "test failed: test_ticks. AssertionError: assert 1 == 2", file: PY_TEST, fix: "quality-check › Fixing, not passing" },
      { check: "TST-8", blocking: false, subject: measured("new statements not run", 1), message: expect.stringMatching(/^1 new statements are not run by any test \(lines 6\)/), file: PY, fix: "testing › A test must be able to fail" },
      { check: "TST-19", blocking: false, subject: named("test timings"), message: "1 tests ran in 1 ms; slowest: test_ticks (1 ms)" },
    ]);
    const reports = reportsOf(push.calls[0]!.args);
    expect(push.calls).toEqual([
      { file: join(root, "apps/server/src/bin/pytest"), cwd: join(root, "apps/server/src"), args: [`--junit=${reports}/junit.xml`, "--cov", `--cov-report=lcov:${reports}/lcov.info`] },
    ]);
  });

  test("a run that writes no report, or one it cannot read, is a blocking finding that says the check did not run", async () => {
    const root = stackRepo();
    const repo = fakeRepo({ head: { [CLOCK]: "b" } });
    const stack = stackOf({ web: { command: ["bin/test", "--junit={junit}"], related: ["bin/test", "--junit={junit}", "{changed}"] } });

    const crashed = await runChecks(repo, fakeTools({ roles: pigenMap(), base: root, stack, applied: ["BLD-2"], exec: () => ({ status: 1, stderr: "Startup Error: no config" }) }), checksOf("BLD-2"));
    expect(crashed.findings).toEqual([
      { check: "BLD-2", blocking: true, subject: named("the check itself failed, so it did not run"), message: "the check itself failed, so it did not run: the tests of web wrote no JUnit XML report: Startup Error: no config" },
    ]);

    const unreadable = await runChecks(repo, fakeTools({ roles: pigenMap(), base: root, stack, applied: ["BLD-2"], exec: (call) => void write(reportsOf(call.args), "junit.xml", "{}") }), checksOf("BLD-2"));
    expect(unreadable.findings).toEqual([
      expect.objectContaining({ check: "BLD-2", blocking: true, message: expect.stringMatching(/^the check itself failed, so it did not run: the tests of web's report is not a JUnit report/) }),
    ]);
  });

  test("with no test command the checks are off, not set in .zita/stack.json; TST-8 is off with no {lcov}; a missing program is a missing tool", async () => {
    const root = stackRepo();
    const repo = fakeRepo({ head: { [CLOCK]: "b" } });
    const none = await runChecks(repo, fakeTools({ roles: pigenMap(), base: root, applied: ["BLD-2", "TST-8", "TST-21"] }), checksOf("BLD-2", "TST-8", "TST-21"));
    expect(none.unavailable).toEqual(
      ["BLD-2", "TST-8", "TST-21"].map((check) => ({ check, reason: "not set in .zita/stack.json: projects.<project>.tests (run the stack stage of /zita align-harness)" })),
    );

    const bare = await runChecks(repo, fakeTools({ roles: pigenMap(), base: root, stack: stackOf({ web: { command: ["bin/test", "--junit={junit}"] } }), applied: ["TST-8"] }), checksOf("TST-8"));
    expect(bare.unavailable).toEqual([{ check: "TST-8", reason: expect.stringMatching(/^not set in \.zita\/stack\.json: projects\.<project>\.tests with \{lcov\}/) }]);

    const gone = await runChecks(repo, fakeTools({ roles: pigenMap(), base: root, stack: stackOf({ web: { command: ["pytest", "{junit}"] } }), applied: ["BLD-2"] }), checksOf("BLD-2"));
    expect(gone.unavailable).toEqual([{ check: "BLD-2", reason: "the test command of web: its program pytest is not found on PATH. Install it, or fix it in .zita/stack.json" }]);
  });

  test("the gates that run vitest alone are off, not missing a tool, in a repo with no node_modules/.bin/vitest", async () => {
    const run = await runChecks(fakeRepo({ head: { [CLOCK]: "b" } }), fakeTools({ roles: pigenMap(), base: stackRepo(), stack: stackOf({ server: PYTEST }), applied: ["TST-1"] }), checksOf("TST-1"));
    expect(run.unavailable).toEqual([{ check: "TST-1", reason: expect.stringMatching(/^this check runs the repo's node_modules\/\.bin\/vitest/) }]);
  });

  test("a gate that runs vitest on a copy is off, naming the setting, while no project lists its installed folders: the copy would hold no vitest", async () => {
    const root = makeDir("zita-vitest-");
    chmodSync(write(root, "node_modules/.bin/vitest", "#!/bin/sh\n"), 0o755);
    const run = (stack: Stack) => runChecks(fakeRepo({ head: { [CLOCK]: "b" } }), fakeTools({ roles: pigenMap(), base: root, stage: "push", stack, applied: ["TST-1"] }), checksOf("TST-1"));
    const notSet = "not set in .zita/stack.json: projects.<p>.installed (run the stack stage of /zita align-harness)";

    // No stack.json, or one whose entries say nothing of the project: nothing is linked by its name.
    expect((await run(emptyStack("/no-zita"))).unavailable).toEqual([{ check: "TST-1", reason: notSet }]);
    expect((await run(parseStack(JSON.stringify({ version: 1, projects: { web: {} } }), pigenMap()))).unavailable).toEqual([{ check: "TST-1", reason: notSet }]);
    expect((await run(parseStack(JSON.stringify({ version: 1, projects: { web: { installed: ["../node_modules"] } } }), pigenMap()))).unavailable).toEqual([]);
  });

  test("a gate that works on a copy of the tree is off, naming the setting, while a project the stack reads does not list its installed folders", async () => {
    const root = stackRepo();
    const run = (stack: Stack) => runChecks(fakeRepo({ head: { [PY]: "x" } }), fakeTools({ roles: pigenMap(), base: root, stage: "push", stack, applied: ["TST-21"] }), checksOf("TST-21"));

    const related = { ...PYTEST, related: PYTEST.command };
    expect(await run(stackWith({ server: related, web: related }, null))).toMatchObject({
      ran: [],
      unavailable: [{ check: "TST-21", reason: "not set in .zita/stack.json: projects.server.installed, projects.web.installed (run the stack stage of /zita align-harness)" }],
    });
    // Only the projects it reruns need their folders listed: web's full suite is never rerun.
    expect((await run(stackWith({ server: related, web: PYTEST }, null))).unavailable).toEqual([
      { check: "TST-21", reason: "not set in .zita/stack.json: projects.server.installed (run the stack stage of /zita align-harness)" },
    ]);
    // An empty list says the project installs nothing: the gate runs, where a project names its related tests.
    expect((await run(stackWith({ server: PYTEST }, []))).unavailable).toEqual([
      { check: "TST-21", reason: "not set in .zita/stack.json: projects.server.tests.related (run the stack stage of /zita align-harness)" },
    ]);
    expect((await run(stackWith({ server: related }, []))).unavailable).toEqual([]);
    // Its first run is the stage's run of every project: a project it does not rerun whose program is missing turns it off, never a failure.
    expect((await run(stackWith({ server: related, web: { command: ["bin/missing", "--junit={junit}"] } }, []))).unavailable).toEqual([
      { check: "TST-21", reason: expect.stringContaining("the test command of web: its program bin/missing is not found") },
    ]);
  });

  test("TST-21 reruns the test files that failed in the stage's run, shuffled with the project's shuffle arguments, in the runner's order without them", async () => {
    const run = async (pytest: ProjectTests, failsFirst = true) => {
      const root = stackRepo();
      // The reruns work on a copy of the tree, which git lists. The programs sit in an ignored folder, as a
      // virtual environment does: the copy has none, and they are found in the working tree.
      execFileSync("git", ["init", "-q"], { cwd: root });
      write(root, ".gitignore", "bin/\n");
      const tools = fakeTools({
        roles: pigenMap(),
        base: root,
        gitRoot: root,
        stage: "push",
        stack: stackOf({ server: pytest }),
        applied: ["TST-21"],
        // The stage's run, the first call, fails the test; the reruns pass it.
        exec: (call) => void write(reportsOf(call.args), "junit.xml", junit([["common.test_clock", "test_ticks", failsFirst && tools.calls.length === 1 ? "flaky" : undefined]])),
      });
      const found = await runChecks(fakeRepo({ head: { [PY]: "x", [PY_TEST]: "x" } }), tools, checksOf("TST-21"));
      return { found: found.findings, args: tools.calls.map((call) => call.args.slice(3)) };
    };

    // The related command is the full one here, so the arguments read the same.
    const related = { ...PYTEST, related: PYTEST.command };
    const shuffled = await run(related);
    expect(shuffled.found).toMatchObject([{ check: "TST-21", file: PY_TEST, message: expect.stringMatching(/^this test passed 3 times and failed 1 times/) }]);
    // The stage's run is shuffled only when TST-20 is applied; each rerun is.
    expect(shuffled.args).toEqual([[], ...Array.from({ length: 3 }, () => ["-p", "randomly"])]);
    const { shuffle: _shuffle, ...unshuffled } = related;
    expect((await run(unshuffled)).args).toEqual(Array.from({ length: 4 }, () => []));
    // Every test passed in the stage's run: nothing is rerun.
    expect(await run(related, false)).toEqual({ found: [], args: [[]] });
  });

  test("every project's tests run side by side, started before any other check; their findings come back in the projects' order", async () => {
    const root = stackRepo();
    const tools = fakeTools({
      roles: pigenMap(),
      base: root,
      stage: "push",
      stack: stackOf({ server: PYTEST, web: { command: ["bin/test", "--junit={junit}"] } }),
      applied: ["BLD-2", "SIM-1"],
      exec: (call) => void write(reportsOf(call.args), "junit.xml", junit([["suite", call.file.endsWith("pytest") ? "server test" : "web test", "broken"]])),
    });
    // Each command ends only once both have started: run one after the other, they would never end.
    const { promise: bothStarted, resolve: bothHaveStarted } = Promise.withResolvers<void>();
    const exec = tools.exec;
    tools.exec = async (...call) => {
      const ran = exec(...call);
      if (tools.calls.length === 2) bothHaveStarted();
      let timer: NodeJS.Timeout | undefined;
      const oneAfterTheOther = new Promise((_, fail) => {
        timer = setTimeout(() => fail(new Error("the test commands ran one after the other")), 2000);
      });
      try {
        await Promise.race([bothStarted, oneAfterTheOther]);
      } finally {
        clearTimeout(timer);
      }
      return ran;
    };
    const started: string[] = [];
    const deadCode = { id: "SIM-1", roles: [], run: () => (started.push(`SIM-1 after ${String(tools.calls.length)} test commands`), []) };

    const run = await runChecks(fakeRepo({ head: { [PY]: "x" } }), tools, [deadCode, ...checksOf("BLD-2")]);

    expect(started).toEqual(["SIM-1 after 2 test commands"]);
    expect(run.findings.map((finding) => finding.message)).toEqual(["test failed: server test. AssertionError: broken", "test failed: web test. AssertionError: broken"]);
  });

  test("TST-21 reruns the failed tests whose file the report names, and a finding names those whose file it does not: never a silent pass", async () => {
    const root = stackRepo();
    execFileSync("git", ["init", "-q"], { cwd: root });
    write(root, ".gitignore", "bin/\n");
    const tools = fakeTools({
      roles: pigenMap(),
      base: root,
      gitRoot: root,
      stage: "push",
      stack: stackOf({ server: { ...PYTEST, related: PYTEST.command } }),
      applied: ["TST-21"],
      // The stage's run fails a test of a known file, and one the report names no file for; the reruns pass the first.
      exec: (call) =>
        void write(
          reportsOf(call.args),
          "junit.xml",
          junit([
            ["common.test_clock", "test_ticks", tools.calls.length === 1 ? "flaky" : undefined],
            ["nowhere.test_gone", "test_gone", "broken"],
          ]),
        ),
    });

    const run = await runChecks(fakeRepo({ head: { [PY]: "x", [PY_TEST]: "x" } }), tools, checksOf("TST-21"));

    expect(run.findings).toMatchObject([
      { check: "TST-21", file: PY_TEST, message: expect.stringMatching(/^this test passed 3 times and failed 1 times/) },
      { check: "TST-21", message: expect.stringMatching(/^the test report names no file of the repo for 1 failed test, so TST-21 could not rerun them: test_gone \(server\)\./) },
    ]);
    expect(tools.calls).toHaveLength(4);
  });

  test("TST-21's reruns on a copy of the tree give {changedAbsolute} as paths in the copy", async () => {
    const root = stackRepo();
    execFileSync("git", ["init", "-q"], { cwd: root });
    write(root, ".gitignore", "bin/\n");
    const tools = fakeTools({
      roles: pigenMap(),
      base: root,
      gitRoot: root,
      stage: "push",
      stack: stackOf({ web: { command: ["bin/vitest", "run", "--junit={junit}"], related: ["bin/vitest", "related", "{changedAbsolute}", "--junit={junit}"] } }),
      applied: ["TST-21"],
      exec: (call) => void write(reportsOf(call.args), "junit.xml", junit([["common/a.test.ts", "a", tools.calls.length === 1 ? "failed" : undefined]])),
    });
    await runChecks(fakeRepo({ head: { [CLOCK]: "x", "apps/web/src/common/a.test.ts": "x" } }), tools, checksOf("TST-21"));

    // The stage's run, in the working tree, gives the changed files; each rerun, in the copy, gives the test file that failed.
    const [stage, ...reruns] = tools.calls;
    expect(stage!.cwd.startsWith(root)).toBe(true);
    expect(stage!.args.slice(1, 3).toSorted()).toEqual([join(stage!.cwd, "common/a.test.ts"), join(stage!.cwd, "common/clock.ts")]);
    expect(reruns).toHaveLength(3);
    for (const call of reruns) {
      expect(call.cwd.startsWith(root)).toBe(false);
      expect(call.args.slice(1, -1)).toEqual([join(call.cwd, "common/a.test.ts")]);
    }
  });
});

describe("TST-8 new lines are covered", () => {
  test("flags added lines that no test ran", () => {
    const repo = fakeRepo({ base: { [CLOCK]: "const a = 1;" }, head: { [CLOCK]: "const a = 1;\nconst b = 2;\nconst c = 3;" } });
    const coverage = readLcov("vitest", lcov({ [`/repo/${CLOCK}`]: { 1: 0, 2: 1, 3: 0 } }), "/repo");

    expect(uncoveredNewLines(repo, pigen(), coverage, () => true)).toEqual([
      {
        subject: measured("new statements not run", 1),
        file: CLOCK,
        message: "1 new statements are not run by any test (lines 3). Add the case that reaches them, or delete them",
        fix: "testing › A test must be able to fail",
      },
    ]);
  });

  test("leaves alone assertNever and the branch that calls it, which cannot run", () => {
    const path = "apps/server/src/features/session/domain/label.ts";
    const repo = fakeRepo({
      head: {
        [path]: [
          "function assertNever(value: never): never {",
          "  throw new Error(String(value));",
          "}",
          "export function label(kind: 'a' | 'b'): number {",
          "  switch (kind) {",
          "    case 'a':",
          "      return 1;",
          "    case 'b':",
          "      return 2;",
          "    default:",
          "      return assertNever(kind);",
          "  }",
          "}",
        ].join("\n"),
      },
    });
    const coverage = new Map([[path, new Map([[2, 0], [7, 1], [9, 0], [11, 0]])]]);

    expect(uncoveredNewLines(repo, pigen(), coverage, () => true)).toMatchObject([
      { file: path, message: "1 new statements are not run by any test (lines 9). Add the case that reaches them, or delete them" },
    ]);
  });

  test("knows the lines that cannot run by design in each language it parses", () => {
    expect([...linesUnreachableByDesign("a.tsx", "const x = <b/>;\nfunction f(k: never) {\n  assertNever(k);\n}\n")]).toEqual([3]);
    expect([...linesUnreachableByDesign("a.js", "function assertNever(v) {\n  throw v;\n}\nthrow assertNever(1);\n")]).toEqual([1, 2, 3, 4]);
    expect([...linesUnreachableByDesign("a.py", "assertNever(1)\n")]).toEqual([]);
  });

  test("flags changed code that no test loads at all", () => {
    const repo = fakeRepo({ head: { [CLOCK]: "export function now() { return 1; }" } });

    expect(uncoveredNewLines(repo, pigen(), new Map(), () => true)).toMatchObject([{ file: CLOCK, message: expect.stringMatching(/^no test runs this file/) }]);
  });

  test("asks coverage only of code that plays a role: not type-only files, registries, adapters, tests or files outside the map, such as config files", () => {
    const repo = fakeRepo({
      head: {
        "apps/web/src/common/shape.ts": "export interface Shape { side: number }",
        "apps/web/src/app/main.tsx": "export function start() { return 1; }",
        "apps/web/src/common/adapters/api-client.ts": "export function get() { return 1; }",
        "apps/web/src/common/clock.test.ts": "const run = () => 1;",
        "apps/server/scripts/stage-pi.ts": "export function stage() { return 1; }",
        "apps/web/vite.config.ts": "export default () => 1;",
      },
    });

    expect(uncoveredNewLines(repo, pigen(), new Map(), () => true)).toEqual([]);
  });

  test("knows no config file by its name: one that plays a role is asked like any code", () => {
    const repo = fakeRepo({ head: { "packages/catalog/vitest.config.ts": "export default () => 1;" } });

    expect(uncoveredNewLines(repo, pigen(), new Map(), () => true)).toMatchObject([{ file: "packages/catalog/vitest.config.ts", message: expect.stringMatching(/^no test runs this file/) }]);
  });
});

describe("TST-19 fast feedback", () => {
  test("reports the total time and the slowest test", () => {
    const cases = readJUnit("vitest", junit([["a.test.ts", "quick", undefined, 0.0024], ["a.test.ts", "slow", undefined, 0.0402]]), [], "/repo");

    expect(testTimings(cases)).toEqual([{ subject: named("test timings"), message: "2 tests ran in 43 ms; slowest: slow (40 ms)" }]);
  });
});

describe("SIM-1 no dead code", () => {
  test("turns each unused file, export and dependency knip reports into a finding", () => {
    const report = readKnip(
      JSON.stringify({
        issues: [
          { file: "apps/server/src/common/clock.ts", files: [{ name: "apps/server/src/common/clock.ts" }], binaries: [{ name: "pi" }] },
          { file: "apps/server/src/features/health/domain/uptime.ts", exports: [{ name: "reached", line: 13 }], types: [{ name: "Up" }] },
          { file: "package.json", dependencies: [{ name: "left-pad" }], devDependencies: [{ name: "jest" }], unlisted: [{ name: "chalk" }] },
        ],
      }),
    );

    expect(deadCode(report).map((found) => [found.file, found.line, found.message])).toEqual([
      ["apps/server/src/common/clock.ts", undefined, "nothing imports this file. Delete it, or wire it in"],
      ["apps/server/src/features/health/domain/uptime.ts", 13, "export reached is used nowhere else. Drop the export, or delete the code"],
      ["apps/server/src/features/health/domain/uptime.ts", undefined, "exported type Up is used nowhere else. Drop the export, or delete it"],
      ["package.json", undefined, "dependency left-pad is installed but never imported. Remove it"],
      ["package.json", undefined, "dev dependency jest is installed but never used. Remove it"],
      ["package.json", undefined, "chalk is imported but missing from this workspace's manifest"],
    ]);
    expect(deadCode(report).every((found) => found.fix === "design-doctrine › Build for today")).toBe(true);
  });

  test("a report it cannot read throws, so the check says it did not run", () => {
    expect(() => readKnip("Error: cannot find knip.json")).toThrow("knip did not write the JSON report this check reads. It wrote: Error: cannot find knip.json");
    expect(() => readKnip(JSON.stringify({ issues: [{ files: [] }] }))).toThrow("knip's report does not have the shape this check reads at issues.0.file");
  });

  /** SIM-1 on pigen's projects with `projects` as their stack entries; knip answers each run with `reports`, by the folder it ran in. */
  const knipRun = async (projects: object, reports: Readonly<Record<string, object>> = {}) => {
    const base = makeDir("zita-knip-");
    const stack = parseStack(JSON.stringify({ version: 1, projects }), pigenMap());
    const tools = fakeTools({
      roles: pigenMap(),
      stack,
      base,
      applied: ["SIM-1"],
      packageRoot: ZITA,
      exec: (call) => ({ stdout: JSON.stringify(reports[call.cwd.slice(base.length + 1)] ?? { issues: [] }) }),
    });
    const run = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), tools, checksOf("SIM-1"));
    return { run, folders: tools.calls.map((call) => call.cwd.slice(base.length + 1)) };
  };
  const npm = (...paths: string[]) => ({ manifests: paths.map((path) => ({ path, format: "npm" })) });

  test("runs knip once from the folder of each npm manifest the stack lists that sits under no other, and reports each file from the folder holding .zita/", async () => {
    // pigen's own: the workspace's manifest at the top, and one per app and package under it.
    const workspace = await knipRun({ server: npm("../package.json", "../../../package.json"), web: npm("../package.json"), packages: npm("ui/package.json") });
    expect(workspace.folders).toEqual([""]);

    // Two projects that share no manifest: one run each, from the manifest's folder.
    const apart = await knipRun(
      { server: npm("../package.json"), web: npm("../package.json") },
      {
        "apps/server": { issues: [{ file: "src/common/clock.ts", exports: [{ name: "now", line: 3 }] }] },
        "apps/web": { issues: [{ file: "package.json", dependencies: [{ name: "left-pad" }] }] },
      },
    );
    expect(apart.folders).toEqual(["apps/server", "apps/web"]);
    expect(apart.run.findings.map((found) => [found.file, found.line, found.message.split(".")[0]])).toEqual([
      ["apps/server/src/common/clock.ts", 3, "export now is used nowhere else"],
      ["apps/web/package.json", undefined, "dependency left-pad is installed but never imported"],
    ]);
  });

  test("a manifest above the folder holding .zita/ is the outermost one: knip runs from its folder, and each file is still reported from the folder holding .zita/", async () => {
    const repo = makeDir("zita-knip-above-");
    const base = join(repo, "app");
    const roles = { ...mapOf([{ name: "app", root: ".", roles: {} }]), base };
    const stack = parseStack(JSON.stringify({ version: 1, projects: { app: npm("package.json", "../package.json") } }), roles);
    const tools = fakeTools({
      roles,
      stack,
      base,
      applied: ["SIM-1"],
      packageRoot: ZITA,
      exec: () => ({ stdout: JSON.stringify({ issues: [{ file: "app/src/clock.ts", exports: [{ name: "now" }] }, { file: "package.json", dependencies: [{ name: "left-pad" }] }] }) }),
    });

    const run = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), tools, checksOf("SIM-1"));

    expect(tools.calls.map((call) => call.cwd)).toEqual([repo]);
    expect(run.findings.map((found) => found.file)).toEqual(["src/clock.ts", "../package.json"]);
  });

  test("is off with no npm manifest listed: knip reads the code from one, and zita looks for none", async () => {
    const none = await knipRun({});
    expect(none.run.unavailable).toEqual([{ check: "SIM-1", reason: "not set in .zita/stack.json: projects.<p>.manifests (run the stack stage of /zita align-harness)" }]);

    // A project the stack reads that does not list its manifests is named.
    const unset = await knipRun({ server: { language: "typescript" }, web: { manifests: [] } });
    expect(unset.folders).toEqual([]);
    expect(unset.run.unavailable).toEqual([{ check: "SIM-1", reason: "not set in .zita/stack.json: projects.server.manifests (run the stack stage of /zita align-harness)" }]);

    const python = await knipRun({ server: { manifests: [{ path: "pyproject.toml", format: "pep621" }] }, web: { manifests: [] } });
    expect(python.folders).toEqual([]);
    expect(python.run.unavailable).toEqual([{ check: "SIM-1", reason: "no npm manifest listed in .zita/stack.json (projects.<p>.manifests): knip reads the code from one" }]);

    const noKnip = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), fakeTools({ roles: pigenMap(), applied: ["SIM-1"] }), checksOf("SIM-1"));
    expect(noKnip.unavailable).toEqual([{ check: "SIM-1", reason: "knip is missing from zita's dependencies. Reinstall zita" }]);
  });
});

/** A graph where each module imports the ones listed. */
function graphOf(modules: Record<string, string[]>): Graph {
  return readGraph(
    JSON.stringify({ modules: Object.entries(modules).map(([source, imports]) => ({ source, dependencies: imports.map((resolved) => ({ resolved })) })) }),
  );
}

const messages = (found: readonly Found[]) => found.map((finding) => `${finding.file ?? ""} ${finding.message.split(":")[0] ?? ""}`);

describe("the import graph, its walls read from roles", () => {
  test("FEA-1: a feature imports no other feature, and only the registries import a feature", () => {
    const graph = graphOf({
      "apps/server/src/features/health/domain/uptime.ts": ["apps/server/src/features/session/routes.ts", "apps/server/src/features/health/domain/x.ts"],
      "apps/server/src/common/clock.ts": ["apps/server/src/features/health/domain/uptime.ts"],
      "apps/server/src/app/create-app.ts": ["apps/server/src/features/health/routes.ts"],
      "apps/web/src/features/health/HealthStatus.tsx": ["apps/server/src/features/health/routes.ts"],
    });

    expect(messages(featureWalls(graph, pigen()))).toEqual([
      "apps/server/src/features/health/domain/uptime.ts imports apps/server/src/features/session/routes.ts",
      "apps/server/src/common/clock.ts imports apps/server/src/features/health/domain/uptime.ts",
      // The same feature name in another app is another feature.
      "apps/web/src/features/health/HealthStatus.tsx imports apps/server/src/features/health/routes.ts",
    ]);
    expect(featureWalls(graph, pigen()).every((found) => found.fix === "feature-slices › Nothing reaches in")).toBe(true);
  });

  test("FEA-6: platform code imports only platform code and outside packages", () => {
    const graph = graphOf({
      "apps/server/src/common/clock.ts": ["apps/server/src/features/health/domain/uptime.ts", "apps/server/src/common/logger.ts", "node_modules/zod/index.js"],
      "packages/ui/src/icons.ts": ["packages/protocol/src/session.ts"],
    });

    expect(messages(platformWalls(graph, pigen()))).toEqual(["apps/server/src/common/clock.ts imports apps/server/src/features/health/domain/uptime.ts"]);
  });

  test("ARC-1: nothing below imports the registry, and domain, adapters and actions never reach the layers above them", () => {
    const graph = graphOf({
      "apps/server/src/features/health/domain/uptime.ts": ["apps/server/src/common/helper.ts"],
      "apps/server/src/common/helper.ts": ["apps/server/src/features/session/adapters/folders.ts"],
      "apps/server/src/features/health/actions/check-health.ts": ["apps/server/src/features/health/domain/uptime.ts", "apps/server/src/features/health/routes.ts"],
      "apps/server/src/features/session/adapters/folders.ts": [],
      "apps/server/src/features/health/routes.ts": ["apps/server/src/app/create-app.ts"],
      "apps/server/src/features/health/health.test.ts": ["apps/server/src/app/create-app.ts"],
      "apps/server/src/app/create-app.ts": [],
    });

    expect(messages(layerWalls(graph, pigen()))).toEqual([
      "apps/server/src/features/health/routes.ts imports apps/server/src/app/create-app.ts",
      "apps/server/src/features/health/domain/uptime.ts imports apps/server/src/features/session/adapters/folders.ts",
      "apps/server/src/features/health/actions/check-health.ts imports apps/server/src/features/health/routes.ts",
      "apps/server/src/features/health/actions/check-health.ts imports apps/server/src/app/create-app.ts",
    ]);
  });

  test("FEA-7: reports platform code only one feature uses", () => {
    const graph = graphOf({
      "packages/catalog/src/index.ts": [],
      "packages/ui/src/icons.ts": [],
      "apps/server/src/common/logger.ts": [],
      "apps/server/src/features/session/routes.ts": ["packages/catalog/src/index.ts", "packages/ui/src/icons.ts", "apps/server/src/common/logger.ts"],
      "apps/server/src/features/health/routes.ts": ["apps/server/src/common/logger.ts"],
      "apps/server/src/common/logger.test.ts": ["packages/catalog/src/index.ts"],
    });

    expect(sharedTooEarly(graph, pigen())).toEqual([
      {
        subject: named("packages/catalog/src/index.ts", "session"),
        message: 'only feature "session" uses this platform module. Code is shared on its third use; until then it lives in the feature',
        file: "packages/catalog/src/index.ts",
        fix: "feature-slices › Shared on the third use",
      },
    ]);
  });

  test("reads each project the stack says is TypeScript with dependency-cruiser, from the folder holding .zita/, with the first config it names, and one reading serves the four checks", async () => {
    const base = makeDir("zita-graph-");
    // A tsconfig.json nobody names is not picked up: web names no typeConfig, so it is not read.
    write(base, "apps/web/tsconfig.json", "{}");
    const tools = fakeTools({
      roles: pigenMap(),
      stack: parseStack(
        JSON.stringify({
          version: 1,
          projects: {
            server: { language: "typescript", typeConfig: "../tsconfig.json", installed: [] },
            web: { language: "typescript" },
            packages: { language: "typescript", typeConfig: ["ui/tsconfig.json", "protocol/tsconfig.json"], installed: [] },
          },
        }),
        pigenMap(),
      ),
      base,
      applied: ["FEA-1", "FEA-6", "ARC-1", "FEA-7"],
      packageRoot: ZITA,
      exec: (call) => ({
        stdout: JSON.stringify(
          call.args[1] === "apps/server/src"
            ? { modules: [{ source: "apps/server/src/common/clock.ts", dependencies: [{ resolved: "apps/server/src/features/health/routes.ts" }] }] }
            : { modules: [] },
        ),
      }),
    });

    const run = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), tools, checksOf("FEA-1", "FEA-6", "ARC-1", "FEA-7"));

    expect(tools.calls.map((call) => [call.cwd, call.args[1], call.args.slice(4, -2)])).toEqual([
      [base, "apps/server/src", ["--ts-config", "apps/server/tsconfig.json"]],
      [base, "packages", ["--ts-config", "packages/ui/tsconfig.json"]],
    ]);
    expect(run.findings.map((found) => found.check)).toEqual(["FEA-1", "FEA-6"]);
  });

  test("dependency-cruiser follows no import into the folders the stack says packages are installed in, and is told no folder or file name of zita's own", async () => {
    const optionsWith = async (server: object) => {
      let config = "";
      const stack = parseStack(JSON.stringify({ version: 1, projects: { server: { language: "typescript", typeConfig: "../tsconfig.json", ...server } } }), pigenMap());
      const tools = fakeTools({
        roles: pigenMap(),
        stack,
        applied: ["FEA-1"],
        packageRoot: ZITA,
        exec: (call) => {
          config = readFileSync(call.args[3] ?? "", "utf8");
          return { stdout: JSON.stringify({ modules: [] }) };
        },
      });
      await runChecks(fakeRepo({ head: { "a.ts": "x" } }), tools, checksOf("FEA-1"));
      return (JSON.parse(config.slice("module.exports = ".length, config.lastIndexOf(";"))) as { options: { doNotFollow?: { path: string[] }; exclude?: unknown } }).options;
    };

    const listed = await optionsWith({ installed: ["../node_modules", "../../../vendor/pkgs"] });
    const notFollowed = (options: typeof listed) => (path: string) => (options.doNotFollow?.path ?? []).some((pattern) => new RegExp(pattern).test(path));
    const paths = ["apps/server/node_modules/zod/index.js", "vendor/pkgs/x.js", "node_modules/zod/index.js", "apps/server/node_modules.ts", "packages/ui/dist/a.js", "apps/server/src/a.gen.ts"];
    expect(paths.filter(notFollowed(listed))).toEqual(["apps/server/node_modules/zod/index.js", "vendor/pkgs/x.js"]);
    // Generated and built files are left out by the role map's unread list, after the graph is read.
    expect(listed).not.toHaveProperty("exclude");
    expect(await optionsWith({ installed: [] })).not.toHaveProperty("doNotFollow");
  });

  test("an installed folder that is a link is not followed into where it points either: the graph is read by real paths", async () => {
    const repo = makeDir("zita-graph-link-");
    const base = join(repo, "checkout");
    write(repo, "shared/node_modules/zod/index.js", "");
    mkdirSync(join(base, "apps/server"), { recursive: true });
    symlinkSync(join(repo, "shared/node_modules"), join(base, "apps/server/node_modules"));
    let config = "";
    const roles = { ...pigenMap(), base };
    const tools = fakeTools({
      roles,
      stack: parseStack(JSON.stringify({ version: 1, projects: { server: { language: "typescript", typeConfig: "../tsconfig.json", installed: ["../node_modules"] } } }), roles),
      base,
      applied: ["FEA-1"],
      packageRoot: ZITA,
      exec: (call) => {
        config = readFileSync(call.args[3] ?? "", "utf8");
        return { stdout: JSON.stringify({ modules: [] }) };
      },
    });

    await runChecks(fakeRepo({ head: { "a.ts": "x" } }), tools, checksOf("FEA-1"));

    const patterns = (JSON.parse(config.slice("module.exports = ".length, config.lastIndexOf(";"))) as { options: { doNotFollow: { path: string[] } } }).options.doNotFollow.path;
    const notFollowed = (path: string) => patterns.some((pattern) => new RegExp(pattern).test(path));
    expect(["apps/server/node_modules/zod/index.js", "../shared/node_modules/zod/index.js", "../shared/src/a.ts"].filter(notFollowed)).toEqual([
      "apps/server/node_modules/zod/index.js",
      "../shared/node_modules/zod/index.js",
    ]);
  });

  test("the graph checks are off, naming the setting, while a TypeScript project they read does not list its installed folders: every import into its packages would be followed", async () => {
    const typed = (extra: object) => parseStack(JSON.stringify({ version: 1, projects: { server: { language: "typescript", typeConfig: "../tsconfig.json", ...extra }, web: { language: "python" } } }), pigenMap());
    const run = async (stack: Stack) => {
      const tools = fakeTools({ roles: pigenMap(), stack, applied: ["FEA-1"], packageRoot: ZITA, exec: () => ({ stdout: JSON.stringify({ modules: [] }) }) });
      return { ...(await runChecks(fakeRepo({ head: { "a.ts": "x" } }), tools, checksOf("FEA-1"))), calls: tools.calls.length };
    };

    expect(await run(typed({}))).toMatchObject({
      calls: 0,
      unavailable: [{ check: "FEA-1", reason: "not set in .zita/stack.json: projects.server.installed (run the stack stage of /zita align-harness)" }],
    });
    expect(await run(typed({ installed: [] }))).toMatchObject({ calls: 1, ran: ["FEA-1"], unavailable: [] });
  });

  test("with no project the stack says is TypeScript, the graph checks and FEA-4 are off, naming the settings to write, and no tool runs", async () => {
    const tools = fakeTools({ roles: pigenMap(), applied: ["FEA-1", "ARC-1", "FEA-4"], packageRoot: ZITA, stage: "push" });

    const run = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), tools, checksOf("FEA-1", "ARC-1", "FEA-4"));

    const notSet = "not set in .zita/stack.json: projects.server.language, projects.web.language, projects.packages.language";
    expect(run.ran).toEqual([]);
    expect(tools.calls).toEqual([]);
    expect(run.unavailable).toEqual([
      { check: "FEA-1", reason: `the import graph is read in the projects .zita/stack.json says are TypeScript, and there is none: ${notSet}` },
      { check: "ARC-1", reason: `the import graph is read in the projects .zita/stack.json says are TypeScript, and there is none: ${notSet}` },
      { check: "FEA-4", reason: `this check type-checks a copy of the repo with the feature deleted, and .zita/stack.json names no TypeScript project to check: ${notSet}` },
    ]);
  });
});

describe("SIM-5 no copy-paste", () => {
  const duplicate = (first: string, second: string, fragment = "same code") => ({
    firstFile: { name: first, start: 1 },
    secondFile: { name: second, start: 5 },
    lines: 12,
    fragment,
  });

  test("flags a second copy inside one feature", () => {
    expect(copyPaste([duplicate("apps/web/src/features/health/A.tsx", "apps/web/src/features/health/B.tsx")], pigen())).toMatchObject([
      { file: "apps/web/src/features/health/B.tsx", line: 5, fix: "design-doctrine › Reuse before you write" },
    ]);
  });

  test("flags a copy of platform code inside a feature", () => {
    expect(copyPaste([duplicate("apps/web/src/common/clock.ts", "apps/web/src/features/health/A.tsx")], pigen())).toMatchObject([{ file: "apps/web/src/features/health/A.tsx" }]);
  });

  test("lets two features each keep their own copy, and flags the third", () => {
    const two = [duplicate("apps/web/src/features/health/A.tsx", "apps/web/src/features/session/B.tsx")];
    expect(copyPaste(two, pigen())).toEqual([]);
    const three = [...two, duplicate("apps/web/src/features/health/A.tsx", "apps/server/src/features/windows/C.ts")];
    expect(copyPaste(three, pigen())).toMatchObject([
      { file: "apps/web/src/features/session/B.tsx", message: expect.stringContaining("now exist in 3 features") },
      { file: "apps/server/src/features/windows/C.ts" },
    ]);
  });

  test("reads code that plays a role, tests left out", () => {
    expect(copyScope(["apps/web/src/a.ts", "apps/web/src/a.test.ts", "apps/server/scripts/s.ts", "README.md", "packages/ui/src/b.tsx"], pigen())).toEqual([
      "apps/web/src/a.ts",
      "packages/ui/src/b.tsx",
    ]);
  });

  test("reads Python too, its stubs left out", () => {
    expect(copyScope(["apps/server/src/common/clock.py", "apps/server/src/common/clock.pyi", "apps/server/scripts/s.py"], pigen())).toEqual([
      "apps/server/src/common/clock.py",
    ]);
  });

  test("runs zita's jscpd on Python and flags a second copy inside one feature", async () => {
    const base = makeDir("zita-copies-");
    const body = Array.from({ length: 6 }, (_, index) =>
      [`def rule_${String(index)}(a, b):`, `    total = a * ${String(index)} + b`, `    if total > ${String(index)}:`, "        return [total, a, b]", "    return None", ""].join("\n"),
    ).join("\n");
    const files = { "apps/server/src/features/health/a.py": body, "apps/server/src/features/health/b.py": `import os\n\n${body}` };
    for (const [path, content] of Object.entries(files)) write(base, path, content);
    const tools = fakeTools({
      roles: pigenMap(),
      base,
      applied: ["SIM-5"],
      packageRoot: ZITA,
      exec: (call) => {
        const run = spawnSync(call.file, call.args, { cwd: call.cwd, encoding: "utf8" });
        return { status: run.status, stdout: run.stdout, stderr: run.stderr };
      },
    });

    const run = await runChecks(fakeRepo({ head: files }), tools, checksOf("SIM-5"));

    expect(run.findings).toMatchObject([{ check: "SIM-5", blocking: false, file: "apps/server/src/features/health/b.py" }]);
  });

  test("an unreadable report is refused", () => {
    expect(() => readCopies(JSON.stringify({ duplicates: [{ firstFile: {} }] }))).toThrow(/^jscpd's report does not have the shape/);
  });
});

describe("PRD-13 no secrets in the change", () => {
  test("turns each leak gitleaks reports into a finding, its path relative to the folder holding .zita/", () => {
    const report = readLeaks(
      JSON.stringify([{ RuleID: "generic-api-key", Description: "Detected a Generic API Key", File: "app/src/common/adapters/pi-runtime.ts", StartLine: 4, Secret: "REDACTED" }]),
    );

    expect(leakFindings(report, "/repo", "/repo/app", "a secret is about to be committed")).toEqual([
      {
        subject: named("generic-api-key"),
        file: "src/common/adapters/pi-runtime.ts",
        line: 4,
        message:
          "a secret is about to be committed (generic-api-key: Detected a Generic API Key). Take it out, read it from the environment, and replace the real one if it was ever pushed",
        fix: "outside-services › Secrets stay secret",
      },
    ]);
  });

  /** A gitleaks on the machine that writes `leaks` as its report, and a toolbox at `stage` that finds it. */
  function gitleaksTools(stage: "turn-end" | "commit", base: string, leaks: readonly object[] = []) {
    const bin = makeDir("zita-bin-");
    chmodSync(write(bin, "gitleaks", "#!/bin/sh\n"), 0o755);
    return fakeTools({
      roles: pigenMap(),
      base,
      stage,
      applied: ["PRD-13"],
      env: { PATH: bin },
      exec: (call) => {
        writeFileSync(call.args.find((arg) => arg.startsWith("--report-path="))!.slice("--report-path=".length), JSON.stringify(leaks));
      },
    });
  }

  test("runs at turn end and commit, not at push", () => {
    expect(TURN_END_CHECKS.find((check) => check.id === "PRD-13")!.stages).toEqual(["turn-end", "commit"]);
  });

  test("at commit, runs gitleaks on the staged changes from the git root", async () => {
    const tools = gitleaksTools("commit", "/repo");

    const run = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), tools, checksOf("PRD-13"));

    expect(run).toMatchObject({ ran: ["PRD-13"], findings: [] });
    expect(tools.calls[0]!.file).toMatch(/\/gitleaks$/);
    expect(tools.calls[0]!.cwd).toBe("/repo");
    expect(tools.calls[0]!.args.slice(0, 3)).toEqual(["git", "--pre-commit", "--staged"]);
  });

  test("at turn end, runs gitleaks on a copy of the changed plain files as they are now, with the repo's gitleaks settings, and names each leak by its path from the folder holding .zita/", async () => {
    const gitRoot = makeDir();
    const base = join(gitRoot, "app");
    write(gitRoot, ".gitleaks.toml", "[extend]\nuseDefault = true\n");
    write(base, "src/config.ts", "export const key = 1;\n");
    write(base, "src/other.ts", "unchanged\n");
    // A link, a folder (a submodule) and a file gone since the change was read: none is copied.
    symlinkSync(join(base, "src/other.ts"), join(base, "src/link.ts"));
    mkdirSync(join(base, "src/sub"));
    const tools = {
      ...gitleaksTools("turn-end", base, [{ RuleID: "generic-api-key", Description: "Detected a Generic API Key", File: "app/src/config.ts", StartLine: 1, Match: "key = REDACTED" }]),
      gitRoot,
    };
    const repo = fakeRepo({
      base: { "src/gone.ts": "x", "src/other.ts": "unchanged\n" },
      head: { "src/config.ts": "export const key = 1;\n", "src/other.ts": "unchanged\n", "src/link.ts": "", "src/sub": "", "src/raced.ts": "" },
    });
    let scanned: string[] = [];
    const exec = tools.exec;
    tools.exec = async (file, args, cwd) => {
      scanned = readdirSync(cwd, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => relative(cwd, join(entry.parentPath, entry.name)));
      return exec(file, args, cwd);
    };

    const run = await runChecks(repo, tools, checksOf("PRD-13"));

    expect(tools.calls[0]!.args.slice(0, 4)).toEqual(["dir", ".", `--config=${join(gitRoot, ".gitleaks.toml")}`, `--gitleaks-ignore-path=${gitRoot}`]);
    // The changed plain file only, at its path from the git root: not the unchanged one, the deleted one, the link or the folder.
    expect(scanned).toEqual(["app/src/config.ts"]);
    expect(run.findings).toEqual([
      expect.objectContaining({ check: "PRD-13", file: "src/config.ts", line: 1, message: expect.stringMatching(/^a changed file holds a secret \(generic-api-key: /) }),
    ]);
  });

  test("at turn end, a change that only deletes files runs no gitleaks", async () => {
    const tools = gitleaksTools("turn-end", makeDir());

    const run = await runChecks(fakeRepo({ base: { "src/gone.ts": "x" }, head: {} }), tools, checksOf("PRD-13"));

    expect(run).toMatchObject({ ran: ["PRD-13"], findings: [] });
    expect(tools.calls).toEqual([]);
  });

  test("is off, with how to install it, when gitleaks is not on the machine", async () => {
    const run = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), fakeTools({ roles: pigenMap(), applied: ["PRD-13"] }), checksOf("PRD-13"));
    expect(run.ran).toEqual([]);
    expect(run.unavailable).toEqual([
      { check: "PRD-13", reason: "gitleaks is not on this machine. Install: brew install gitleaks (or https://github.com/gitleaks/gitleaks#installing)" },
    ]);
  });
});

describe("PRD-17 security findings", () => {
  test("a rule below error level is minor: it never blocks", () => {
    const report = readSecurity(
      JSON.stringify({
        results: [
          { check_id: "javascript.express.security.x-powered-by", path: "apps/server/src/app/main.ts", start: { line: 3 }, extra: { message: "Leaks the server", severity: "WARNING" } },
          { check_id: "generic.secrets.aws-key", path: "apps/server/src/common/keys.ts", start: { line: 1 }, extra: { message: "AWS key\n", severity: "ERROR" } },
        ],
      }),
    );

    const files: Record<string, string> = { "apps/server/src/app/main.ts": "a\nb\napp.disable('etag');" };
    expect(securityFindings(report, (path) => files[path] ?? null)).toEqual([
      { minor: true, subject: named("javascript.express.security.x-powered-by", subjectKey(flaggedCode("app.disable('etag');"))), message: "Leaks the server [x-powered-by]", file: "apps/server/src/app/main.ts", line: 3, fix: "server-use-case › Who can reach the server" },
      { subject: named("generic.secrets.aws-key", subjectKey(flaggedCode("AWS key\n"))), message: "AWS key [aws-key]", file: "apps/server/src/common/keys.ts", line: 1, fix: "server-use-case › Who can reach the server" },
    ]);
  });

  test("runs the opengrep on PATH with the rule pack in zita's folder over each project, and is off when either is missing", async () => {
    const bin = makeDir("zita-bin-");
    chmodSync(write(bin, "opengrep", "#!/bin/sh\n"), 0o755);
    const home = makeDir("zita-home-");
    const repo = fakeRepo({ head: { "a.ts": "x" } });
    const security = (env: NodeJS.ProcessEnv) => runChecks(repo, fakeTools({ roles: pigenMap(), applied: ["PRD-17"], env }), checksOf("PRD-17"));

    const noPack = await security({ PATH: bin, ZITA_HOME: home });
    const packFile = join(home, "rules", "opengrep.yaml");
    expect(noPack.unavailable).toEqual([
      {
        check: "PRD-17",
        reason: `opengrep rule pack is not on this machine. Install: curl -fsSL --create-dirs -H 'Accept-Encoding: identity' -o '${packFile}' https://semgrep.dev/c/p/default (the Semgrep registry's default pack, under the Semgrep Rules License), or set ZITA_OPENGREP_RULES to a rule file`,
      },
    ]);

    write(home, "rules/opengrep.yaml", "rules: []\n");
    const noOpengrep = await security({ PATH: "", ZITA_HOME: home });
    expect(noOpengrep.unavailable).toEqual([
      { check: "PRD-17", reason: "opengrep is not on this machine. Install: put opengrep on PATH (https://github.com/opengrep/opengrep#installation)" },
    ]);

    const tools = fakeTools({ roles: pigenMap(), applied: ["PRD-17"], env: { PATH: bin, ZITA_HOME: home }, exec: () => ({ stdout: '{"results":[]}' }) });
    const run = await runChecks(repo, tools, checksOf("PRD-17"));
    expect(run).toMatchObject({ ran: ["PRD-17"], findings: [] });
    expect(tools.calls[0]!.file).toBe(join(bin, "opengrep"));
    expect(tools.calls[0]!.args).toEqual(["scan", "--config", packFile, "--json", "--quiet", "--disable-version-check", "--exclude=.zita", "apps/server/src", "apps/web/src", "packages"]);
  });

  test("gives a curl line that still runs when zita's folder has a quote in its path", async () => {
    const bin = makeDir("zita-bin-");
    chmodSync(write(bin, "opengrep", "#!/bin/sh\n"), 0o755);
    const home = join(makeDir("zita-home-"), "o'brien");
    const off = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), fakeTools({ roles: pigenMap(), applied: ["PRD-17"], env: { PATH: bin, ZITA_HOME: home } }), checksOf("PRD-17"));
    const reason = off.unavailable.find((each) => each.check === "PRD-17")?.reason ?? "";
    expect(reason).toContain(`-o '${home.replace("o'brien", "o'\\''brien")}/rules/opengrep.yaml'`);
    const quoted = /-o ('(?:[^']|'\\'')*')/.exec(reason)?.[1] ?? "";
    expect(execFileSync("sh", ["-c", `printf %s ${quoted}`], { encoding: "utf8" })).toBe(join(home, "rules", "opengrep.yaml"));
  });

  test("takes the rule pack ZITA_OPENGREP_RULES names over the one in zita's folder, and never falls back from it", async () => {
    const bin = makeDir("zita-bin-");
    chmodSync(write(bin, "opengrep", "#!/bin/sh\n"), 0o755);
    const home = makeDir("zita-home-");
    write(home, "rules/opengrep.yaml", "rules: []\n");
    const pack = write(makeDir("zita-pack-"), "rules.yaml", "rules: []\n");
    const repo = fakeRepo({ head: { "a.ts": "x" } });

    const tools = fakeTools({ roles: pigenMap(), applied: ["PRD-17"], env: { PATH: bin, ZITA_HOME: home, ZITA_OPENGREP_RULES: pack }, exec: () => ({ stdout: '{"results":[]}' }) });
    await runChecks(repo, tools, checksOf("PRD-17"));
    expect(tools.calls[0]!.args.slice(0, 3)).toEqual(["scan", "--config", pack]);

    const gone = await runChecks(repo, fakeTools({ roles: pigenMap(), applied: ["PRD-17"], env: { PATH: bin, ZITA_HOME: home, ZITA_OPENGREP_RULES: join(home, "gone.yaml") } }), checksOf("PRD-17"));
    expect(gone.unavailable).toEqual([{ check: "PRD-17", reason: expect.stringMatching(/^opengrep rule pack is not on this machine\./) }]);
  });

  /** opengrep's arguments on each of three turn ends: `.semgrepignore` at the repo's top, then a file of a project, change. */
  async function scansOverThreeTurns(gitRoot?: string): Promise<string[][]> {
    const bin = makeDir("zita-bin-");
    chmodSync(write(bin, "opengrep", "#!/bin/sh\n"), 0o755);
    const home = makeDir("zita-home-");
    write(home, "rules/opengrep.yaml", "rules: []\n");
    const tools = fakeTools({ roles: pigenMap(), ...(gitRoot === undefined ? {} : { gitRoot }), applied: ["PRD-17"], env: { PATH: bin, ZITA_HOME: home }, exec: () => ({ stdout: '{"results":[]}' }) });
    for (const head of [
      { ".semgrepignore": "dist", "packages/a.ts": "x" },
      { ".semgrepignore": "dist\nbuild", "packages/a.ts": "x" },
      { ".semgrepignore": "dist\nbuild", "packages/a.ts": "y" },
    ]) {
      await runChecks(fakeRepo({ head }), tools, checksOf("PRD-17"));
    }
    return tools.calls.map((call) => call.args.filter((arg) => arg.startsWith("--include")));
  }

  test("scans the whole tree again when the repo's own .semgrepignore changes, though it sits outside every project", async () => {
    expect(await scansOverThreeTurns()).toEqual([[], [], ["--include=/packages/a.ts"]]);
  });

  test("scans the whole tree every time when .zita/ sits below the git root", async () => {
    expect(await scansOverThreeTurns(makeDir("zita-git-root-"))).toEqual([[], [], []]);
  });
});

describe("the tool-backed checks", () => {
  test("report over the whole tree for now; the one switch keeps them to the change", () => {
    const repo = fakeRepo({ base: { "a.ts": "1" }, head: { "a.ts": "2", "b.ts": "1" } });
    const found: Found[] = [
      { message: "x", file: "a.ts", subject: named("x") },
      { message: "y", file: "c.ts", subject: named("y") },
    ];
    expect(inScanScope(found, repo)).toEqual(found);
    expect(inScanScope(found, repo, "change")).toEqual([found[0]]);
  });

  test("every fix names a section of a skill zita serves", () => {
    const fixes = [
      "quality-check › Fixing, not passing",
      "testing › A test must be able to fail",
      "design-doctrine › Build for today",
      "feature-slices › Nothing reaches in",
      "feature-slices › Shared on the third use",
      "feature-slices › Wired in one place",
      "functional-core › Values in, values out",
      "server-use-case › The request path",
      "design-doctrine › Reuse before you write",
      "outside-services › Secrets stay secret",
      "server-use-case › Who can reach the server",
    ];
    const sources = ["tests", "sim-1-dead-code", "graph", "sim-5-copy-paste", "prd-13-secrets", "prd-17-security"]
      .map((name) => readFileSync(join(ZITA, "src", "turn-end", "checks", `${name}.ts`), "utf8"))
      .join("\n");
    const used = [...new Set([...sources.matchAll(/"([a-z-]+ › [^"]+)"/g)].map((match) => match[1]!))];
    expect(used.toSorted()).toEqual(fixes.toSorted());
    for (const fix of fixes) {
      const [skill = "", section = ""] = fix.split(" › ");
      expect(SKILLS.map((served) => served.name), fix).toContain(skill);
      const paradigm = readFileSync(join(ZITA, "paradigms", `${skill}.md`), "utf8");
      expect(paradigm.split("\n"), fix).toContain(`## ${section}`);
    }
  });
});
