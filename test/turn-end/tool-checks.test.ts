/**
 * Check seam: each tool-backed check fed a canned tool report and a fake
 * repo, read through pigen's role map. These are pigen's tests for the same
 * scans, with its folder rules replaced by roles.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { SKILLS } from "../../src/skills.ts";
import { featureWalls, layerWalls, platformWalls, readGraph, sharedTooEarly, type Graph } from "../../src/turn-end/checks/graph.ts";
import { readLeaks, stagedSecrets } from "../../src/turn-end/checks/prd-13-staged-secrets.ts";
import { readSecurity, securityFindings } from "../../src/turn-end/checks/prd-17-security.ts";
import { deadCode, readKnip } from "../../src/turn-end/checks/sim-1-dead-code.ts";
import { copyPaste, copyScope, readCopies } from "../../src/turn-end/checks/sim-5-copy-paste.ts";
import { changedCode, failedTests, readCoverage, readTestResults, testTimings, uncoveredNewLines } from "../../src/turn-end/checks/tests.ts";
import type { Found } from "../../src/turn-end/findings.ts";
import { runChecks, TURN_END_CHECKS } from "../../src/turn-end/run.ts";
import { inScanScope } from "../../src/turn-end/toolbox.ts";
import { linesUnreachableByDesign } from "../../src/turn-end/unreachable.ts";
import { makeDir, write } from "../helpers.ts";
import { fakeRepo, pigen, pigenMap } from "./fake-repo.ts";
import { fakeTools } from "./fake-tools.ts";

const CLOCK = "apps/web/src/common/clock.ts";
/** zita's own folder, where its bundled tools are installed. */
const ZITA = join(import.meta.dirname, "..", "..");
const statement = (line: number) => ({ start: { line }, end: { line } });
const checksOf = (...ids: string[]) => TURN_END_CHECKS.filter((check) => ids.includes(check.id));

describe("BLD-2 the affected tests pass", () => {
  test("turns each failed test into a blocking finding with its first failure line", () => {
    const results = readTestResults(
      JSON.stringify({
        testResults: [
          {
            name: "/repo/apps/web/src/common/clock.test.ts",
            status: "failed",
            assertionResults: [
              { fullName: "clock ticks", status: "passed", failureMessages: [] },
              { fullName: "clock stops", status: "failed", failureMessages: ["expected 1 to be 2\n    at clock.test.ts:9"] },
            ],
          },
          { name: "/repo/apps/web/src/common/broken.test.ts", status: "failed", message: "Cannot find module './gone'\n  at x", assertionResults: [] },
        ],
      }),
    );

    expect(failedTests(results, "/repo")).toEqual([
      {
        blocking: true,
        message: "test failed: clock stops. expected 1 to be 2",
        file: "apps/web/src/common/clock.test.ts",
        fix: "quality-check › Fixing, not passing",
      },
      {
        blocking: true,
        message: "this test file failed to run: Cannot find module './gone'",
        file: "apps/web/src/common/broken.test.ts",
        fix: "quality-check › Fixing, not passing",
      },
    ]);
  });

  test("runs the repo's own vitest on the changed code, shuffled when TST-20 is applied, with coverage when TST-8 is", async () => {
    const root = makeDir("zita-runner-");
    chmodSync(write(root, "node_modules/.bin/vitest", "#!/bin/sh\n"), 0o755);
    write(root, "node_modules/@vitest/coverage-v8/package.json", "{}");
    const repo = fakeRepo({ base: { [CLOCK]: "a" }, head: { [CLOCK]: "b", "apps/web/README.md": "x", "apps/web/src/gone.ts": "" } });
    const tools = fakeTools({
      roles: pigenMap(),
      base: root,
      applied: ["BLD-2", "TST-8", "TST-19", "TST-20"],
      exec: (call) => {
        const results = call.args.find((arg) => arg.startsWith("--outputFile="))!.slice("--outputFile=".length);
        const coverage = call.args.find((arg) => arg.startsWith("--coverage.reportsDirectory="))!.slice("--coverage.reportsDirectory=".length);
        write(results, "", JSON.stringify({ testResults: [{ name: join(root, "a.test.ts"), status: "passed", assertionResults: [{ fullName: "a", status: "passed", duration: 3 }] }] }));
        write(coverage, "coverage-final.json", JSON.stringify({ [join(root, CLOCK)]: { statementMap: { "0": statement(1) }, s: { "0": 1 } } }));
      },
    });

    const run = await runChecks(repo, tools, checksOf("BLD-2", "TST-8", "TST-19"));

    expect(run.ran).toEqual(["BLD-2", "TST-8", "TST-19"]);
    expect(run.findings).toEqual([{ check: "TST-19", blocking: false, message: "1 tests ran in 3 ms; slowest: a (3 ms)" }]);
    // One run serves the three checks.
    expect(tools.calls).toHaveLength(1);
    const [call] = tools.calls;
    expect(call!.file).toBe(join(root, "node_modules/.bin/vitest"));
    expect(call!.cwd).toBe(root);
    expect(call!.args.slice(0, 4)).toEqual(["related", "--run", CLOCK, "apps/web/src/gone.ts"]);
    expect(call!.args).toContain("--sequence.shuffle");
    expect(call!.args).toContain("--coverage.reportOnFailure");
  });

  test("a run that writes no report, or one it cannot read, is a blocking finding that says the check did not run", async () => {
    const root = makeDir("zita-runner-");
    chmodSync(write(root, "node_modules/.bin/vitest", "#!/bin/sh\n"), 0o755);
    const repo = fakeRepo({ head: { [CLOCK]: "b" } });

    const crashed = await runChecks(repo, fakeTools({ roles: pigenMap(), base: root, applied: ["BLD-2"], exec: () => ({ status: 1, stderr: "Startup Error: no config" }) }), checksOf("BLD-2"));
    expect(crashed.findings).toEqual([
      { check: "BLD-2", blocking: true, message: "the check itself failed, so it did not run: vitest wrote no report: Startup Error: no config" },
    ]);

    const unreadable = await runChecks(
      repo,
      fakeTools({
        roles: pigenMap(),
        base: root,
        applied: ["BLD-2"],
        exec: (call) => {
          writeFileSync(call.args.find((arg) => arg.startsWith("--outputFile="))!.slice("--outputFile=".length), JSON.stringify({ testResults: [{ name: 1 }] }));
        },
      }),
      checksOf("BLD-2"),
    );
    expect(unreadable.findings).toEqual([
      expect.objectContaining({ check: "BLD-2", blocking: true, message: expect.stringMatching(/^the check itself failed, so it did not run: vitest's report does not have the shape this check reads at testResults\.0\./) }),
    ]);
  });

  test("is off when the repo has no vitest, and TST-8 is off when it has no coverage provider", async () => {
    const root = makeDir("zita-runner-");
    const repo = fakeRepo({ head: { [CLOCK]: "b" } });
    const none = await runChecks(repo, fakeTools({ roles: pigenMap(), base: root, applied: ["BLD-2", "TST-8"] }), checksOf("BLD-2", "TST-8"));
    expect(none.unavailable.map((off) => off.check)).toEqual(["BLD-2", "TST-8"]);

    chmodSync(write(root, "node_modules/.bin/vitest", "#!/bin/sh\n"), 0o755);
    const noCoverage = await runChecks(repo, fakeTools({ roles: pigenMap(), base: root, applied: ["TST-8"] }), checksOf("TST-8"));
    expect(noCoverage.unavailable).toEqual([
      { check: "TST-8", reason: "the repo has no @vitest/coverage-v8 installed, so vitest cannot measure coverage. Install: add @vitest/coverage-v8 to the repo's dev dependencies" },
    ]);
  });

  test("runs nothing when the change touches no code", () => {
    expect(changedCode(fakeRepo({ head: { "README.md": "x", "apps/web/src/a.css": "x", "apps/web/src/a.gen.ts": "x" } }))).toEqual([]);
  });
});

describe("TST-8 new lines are covered", () => {
  test("flags added statements that no test ran", () => {
    const repo = fakeRepo({ base: { [CLOCK]: "const a = 1;" }, head: { [CLOCK]: "const a = 1;\nconst b = 2;\nconst c = 3;" } });
    const coverage = readCoverage(
      JSON.stringify({ [`/repo/${CLOCK}`]: { statementMap: { "0": statement(1), "1": statement(2), "2": statement(3) }, s: { "0": 0, "1": 1, "2": 0 } } }),
    );

    expect(uncoveredNewLines(repo, pigen(), coverage, "/repo")).toEqual([
      {
        blocking: true,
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
    const coverage = { [`/repo/${path}`]: { statementMap: { "0": statement(2), "1": statement(7), "2": statement(9), "3": statement(11) }, s: { "0": 0, "1": 1, "2": 0, "3": 0 } } };

    expect(uncoveredNewLines(repo, pigen(), coverage, "/repo")).toMatchObject([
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

    expect(uncoveredNewLines(repo, pigen(), {}, "/repo")).toMatchObject([{ blocking: true, file: CLOCK, message: expect.stringMatching(/^no test runs this file/) }]);
  });

  test("asks coverage only of code that plays a role: not type-only files, registries, adapters, tests, config or files outside the map", () => {
    const repo = fakeRepo({
      head: {
        "apps/web/src/common/shape.ts": "export interface Shape { side: number }",
        "apps/web/src/app/main.tsx": "export function start() { return 1; }",
        "apps/web/src/common/adapters/api-client.ts": "export function get() { return 1; }",
        "apps/web/src/common/clock.test.ts": "const run = () => 1;",
        "apps/server/scripts/stage-pi.ts": "export function stage() { return 1; }",
        "apps/web/vite.config.ts": "export default { port: 1 };",
        "packages/catalog/vitest.config.ts": "export default () => 1;",
      },
    });

    expect(uncoveredNewLines(repo, pigen(), {}, "/repo")).toEqual([]);
  });
});

describe("TST-19 fast feedback", () => {
  test("reports the total time and the slowest test, never blocking", () => {
    const results = readTestResults(
      JSON.stringify({
        testResults: [
          {
            name: "a.test.ts",
            status: "passed",
            assertionResults: [
              { fullName: "quick", status: "passed", duration: 2.4, failureMessages: [] },
              { fullName: "slow", status: "passed", duration: 40.2, failureMessages: [] },
            ],
          },
        ],
      }),
    );

    expect(testTimings(results)).toEqual([{ blocking: false, message: "2 tests ran in 43 ms; slowest: slow (40 ms)" }]);
  });
});

describe("SIM-1 no dead code", () => {
  test("turns each unused file, export and dependency knip reports into a blocking finding", () => {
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
      ["package.json", undefined, "chalk is imported but missing from this workspace's package.json"],
    ]);
    expect(deadCode(report).every((found) => found.blocking && found.fix === "design-doctrine › Build for today")).toBe(true);
  });

  test("a report it cannot read throws, so the check says it did not run", () => {
    expect(() => readKnip("Error: cannot find knip.json")).toThrow("knip did not write the JSON report this check reads. It wrote: Error: cannot find knip.json");
    expect(() => readKnip(JSON.stringify({ issues: [{ files: [] }] }))).toThrow("knip's report does not have the shape this check reads at issues.0.file");
  });

  test("is off with no package.json to read the code from", async () => {
    const base = makeDir("zita-no-package-");
    const run = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), fakeTools({ roles: pigenMap(), base, applied: ["SIM-1"], packageRoot: ZITA }), checksOf("SIM-1"));
    expect(run.unavailable).toEqual([{ check: "SIM-1", reason: `there is no package.json in ${base}, and knip reads the code from it` }]);

    const noKnip = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), fakeTools({ roles: pigenMap(), base, applied: ["SIM-1"] }), checksOf("SIM-1"));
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
    expect(featureWalls(graph, pigen()).every((found) => found.blocking && found.fix === "feature-slices › Nothing reaches in")).toBe(true);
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

  test("FEA-7: reports, without blocking, platform code only one feature uses", () => {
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
        blocking: false,
        message: 'only feature "session" uses this platform module. Code is shared on its third use; until then it lives in the feature',
        file: "packages/catalog/src/index.ts",
        fix: "feature-slices › Shared on the third use",
      },
    ]);
  });

  test("reads each project with dependency-cruiser from the folder holding .zita/, with the nearest tsconfig, and one reading serves the four checks", async () => {
    const base = makeDir("zita-graph-");
    write(base, "apps/server/tsconfig.json", "{}");
    write(base, "tsconfig.json", "{}");
    const tools = fakeTools({
      roles: pigenMap(),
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

    expect(tools.calls.map((call) => [call.cwd, call.args[1], call.args.slice(-4, -2)])).toEqual([
      [base, "apps/server/src", ["--ts-config", "apps/server/tsconfig.json"]],
      [base, "apps/web/src", ["--ts-config", "tsconfig.json"]],
      [base, "packages", ["--ts-config", "tsconfig.json"]],
    ]);
    expect(run.findings.map((found) => found.check)).toEqual(["FEA-1", "FEA-6"]);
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
      { blocking: true, file: "apps/web/src/features/health/B.tsx", line: 5, fix: "design-doctrine › Reuse before you write" },
    ]);
  });

  test("flags a copy of platform code inside a feature", () => {
    expect(copyPaste([duplicate("apps/web/src/common/clock.ts", "apps/web/src/features/health/A.tsx")], pigen())).toMatchObject([{ blocking: true }]);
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

    expect(run.findings).toMatchObject([{ check: "SIM-5", blocking: true, file: "apps/server/src/features/health/b.py" }]);
  });

  test("an unreadable report is refused", () => {
    expect(() => readCopies(JSON.stringify({ duplicates: [{ firstFile: {} }] }))).toThrow(/^jscpd's report does not have the shape/);
  });
});

describe("PRD-13 no secrets in a commit", () => {
  test("turns each leak gitleaks reports into a blocking finding, its path relative to the folder holding .zita/", () => {
    const report = readLeaks(
      JSON.stringify([{ RuleID: "generic-api-key", Description: "Detected a Generic API Key", File: "app/src/common/adapters/pi-runtime.ts", StartLine: 4, Secret: "REDACTED" }]),
    );

    expect(stagedSecrets(report, "/repo", "/repo/app")).toEqual([
      {
        blocking: true,
        file: "src/common/adapters/pi-runtime.ts",
        line: 4,
        message:
          "a secret is about to be committed (generic-api-key: Detected a Generic API Key). Take it out, read it from the environment, and replace the real one if it was ever pushed",
        fix: "outside-services › Secrets stay secret",
      },
    ]);
  });

  test("runs at commit only, gitleaks on the staged changes from the git root", async () => {
    const bin = makeDir("zita-bin-");
    chmodSync(write(bin, "gitleaks", "#!/bin/sh\n"), 0o755);
    const tools = fakeTools({
      roles: pigenMap(),
      base: "/repo",
      applied: ["PRD-13"],
      env: { PATH: bin },
      exec: (call) => {
        writeFileSync(call.args.find((arg) => arg.startsWith("--report-path="))!.slice("--report-path=".length), "[]");
      },
    });

    expect(TURN_END_CHECKS.find((check) => check.id === "PRD-13")!.stages).toEqual(["commit"]);
    const run = await runChecks(fakeRepo({ head: { "a.ts": "x" } }), tools, checksOf("PRD-13"));
    expect(run).toMatchObject({ ran: ["PRD-13"], findings: [] });
    expect(tools.calls[0]!.file).toBe(join(bin, "gitleaks"));
    expect(tools.calls[0]!.args.slice(0, 3)).toEqual(["git", "--pre-commit", "--staged"]);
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
  test("an error-level rule blocks, the others are reported", () => {
    const report = readSecurity(
      JSON.stringify({
        results: [
          { check_id: "javascript.express.security.x-powered-by", path: "apps/server/src/app/main.ts", start: { line: 3 }, extra: { message: "Leaks the server", severity: "WARNING" } },
          { check_id: "generic.secrets.aws-key", path: "apps/server/src/common/keys.ts", start: { line: 1 }, extra: { message: "AWS key\n", severity: "ERROR" } },
        ],
      }),
    );

    expect(securityFindings(report)).toEqual([
      { blocking: false, message: "Leaks the server [x-powered-by]", file: "apps/server/src/app/main.ts", line: 3, fix: "server-use-case › Who can reach the server" },
      { blocking: true, message: "AWS key [aws-key]", file: "apps/server/src/common/keys.ts", line: 1, fix: "server-use-case › Who can reach the server" },
    ]);
  });

  test("runs the machine's opengrep with the machine's rule pack over each project, and is off when either is missing", async () => {
    const lens = makeDir("zita-lens-");
    chmodSync(write(lens, "bin/opengrep", "#!/bin/sh\n"), 0o755);
    const repo = fakeRepo({ head: { "a.ts": "x" } });

    const noPack = await runChecks(repo, fakeTools({ roles: pigenMap(), applied: ["PRD-17"], env: { PATH: "", PI_LENS_HOME: lens } }), checksOf("PRD-17"));
    expect(noPack.unavailable).toEqual([{ check: "PRD-17", reason: expect.stringMatching(/^opengrep rule pack is not on this machine\. Install: set ZITA_OPENGREP_RULES/) }]);

    const pack = write(makeDir("zita-pack-"), "rules.yaml", "rules: []\n");
    const tools = fakeTools({ roles: pigenMap(), applied: ["PRD-17"], env: { PATH: "", PI_LENS_HOME: lens, ZITA_OPENGREP_RULES: pack }, exec: () => ({ stdout: '{"results":[]}' }) });
    const run = await runChecks(repo, tools, checksOf("PRD-17"));
    expect(run).toMatchObject({ ran: ["PRD-17"], findings: [] });
    expect(tools.calls[0]!.file).toBe(join(lens, "bin/opengrep"));
    expect(tools.calls[0]!.args).toEqual(["scan", "--config", pack, "--json", "--quiet", "--disable-version-check", "--exclude=.zita", "apps/server/src", "apps/web/src", "packages"]);
  });
});

describe("the tool-backed checks", () => {
  test("report over the whole tree for now; the one switch keeps them to the change", () => {
    const repo = fakeRepo({ base: { "a.ts": "1" }, head: { "a.ts": "2", "b.ts": "1" } });
    const found: Found[] = [
      { blocking: true, message: "x", file: "a.ts" },
      { blocking: true, message: "y", file: "c.ts" },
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
    const sources = ["tests", "sim-1-dead-code", "graph", "sim-5-copy-paste", "prd-13-staged-secrets", "prd-17-security"]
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
