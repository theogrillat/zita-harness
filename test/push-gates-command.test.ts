/**
 * Command seam: zita's built command runs the push gates on temporary git
 * repos, with real tools: zita's own vitest, TypeScript and Stryker stand in
 * for the repo's. Each gate works on a copy of the tree, so the working tree
 * is the same, byte for byte, after the run.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { repoHome } from "../src/home.ts";
import { baseRunFile, baseRunsHome } from "../src/turn-end/base-run.ts";
import { recordDispute } from "../src/turn-end/disputes.ts";
import { checkChange } from "../src/turn-end/check-change.ts";
import { flaggedCode, subjectKey } from "../src/turn-end/findings.ts";
import { makeDir, write, writeRoles } from "./helpers.ts";

const ZITA = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ZITA, "dist/cli.js");

const home = makeDir("zita-home-");
const globalConfig = join(home, "gitconfig");
writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
const env = { ...process.env, ZITA_HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" };

function run(command: string, args: readonly string[], cwd: string, extra: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: { ...env, ...extra } });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}
const git = (cwd: string, ...args: string[]) => run("git", args, cwd);
const zita = (cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}) => run(process.execPath, [CLI, ...args], cwd, extra);

/** A small app: features under `src/features/`, registries under `src/app/`, shared code under `src/core/`. */
const PROJECT = {
  name: "app",
  root: ".",
  roles: {
    feature: { include: ["src/features/<feature>/**"] },
    registry: { include: ["src/app/**"] },
    core: { include: ["src/core/**"] },
    test: { include: ["**/*.test.ts"] },
  },
};

/** A committed repo with zita on, `checks` applied (those in `blocking` marked blocking), zita's node_modules standing in for the repo's, which the stack lists as installed. */
function zitaRepo(checks: string[], files: Record<string, string>, blocking: readonly string[] = []): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(checks.map((id) => [id, blocking.includes(id) ? { status: "applied", blocking: true } : { status: "applied" }])) }));
  writeRoles(root, [PROJECT]);
  // The repo's own compiler: zita's install, linked below, stands in for it.
  write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { language: "typescript", typeConfig: "tsconfig.json", types: { compiler: "node_modules/typescript" }, installed: ["node_modules"] } } }));
  write(root, ".gitignore", "node_modules\n");
  write(root, "package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "*", typescript: "*" } }));
  write(
    root,
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { target: "es2022", module: "nodenext", moduleResolution: "nodenext", strict: true, noEmit: true, allowImportingTsExtensions: true, types: [] }, include: ["src"] }),
  );
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  git(root, "add", ".");
  expect(git(root, "commit", "-qm", "start", "--no-verify").code).toBe(0);
  symlinkSync(join(ZITA, "node_modules"), join(root, "node_modules"));
  return root;
}

/** Every file of the working tree but the linked packages, with a hash of its content, and what git says of it. */
function snapshot(root: string): { files: Record<string, string>; status: string } {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files[relative(root, path)] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(root);
  return { files, status: git(root, "status", "--porcelain", "--untracked-files=all").stdout };
}

const REGISTRY = 'import { health } from "../features/health/health.ts";\n\nexport const features = [health];\n';
const HEALTH = 'export function health(): string {\n  return "ok";\n}\n';

describe("FEA-4 delete the feature, at push", () => {
  test("with no override, a feature shared code depends on is a note: the push goes on", () => {
    const root = zitaRepo(["FEA-4"], {
      "src/app/app.ts": REGISTRY,
      "src/features/health/health.ts": HEALTH,
      "src/core/status.ts": 'export const status = (): string => "up";\n',
    });
    write(root, "src/features/health/health.ts", 'export function health(): string {\n  return "fine";\n}\n');
    write(root, "src/core/status.ts", 'import { health } from "../features/health/health.ts";\n\nexport const status = (): string => health();\n');

    const { code, stdout, stderr } = zita(root, ["check", "push"]);

    expect(`${stdout}${stderr}`).toContain("zita: the push checks passed, with 1 note:");
    expect(`${stdout}${stderr}`).toContain('FEA-4 · deleting feature "health" (its folders and its registry lines) breaks the rest');
    expect(code).toBe(0);
  });

  test("marked blocking, a feature shared code depends on stops the push, and the working tree is left as it was", () => {
    const root = zitaRepo(
      ["FEA-4"],
      {
        "src/app/app.ts": REGISTRY,
        "src/features/health/health.ts": HEALTH,
        "src/core/status.ts": 'export const status = (): string => "up";\n',
      },
      ["FEA-4"],
    );
    write(root, "src/features/health/health.ts", 'export function health(): string {\n  return "fine";\n}\n');
    write(root, "src/core/status.ts", 'import { health } from "../features/health/health.ts";\n\nexport const status = (): string => health();\n');
    const before = snapshot(root);

    const { code, stderr } = zita(root, ["check", "push"]);

    expect(stderr).toContain(
      'FEA-4 · deleting feature "health" (its folders and its registry lines) breaks the rest: 1 type errors, the first: src/core/status.ts:1 Cannot find module',
    );
    expect(stderr).toContain("→ feature-slices › Wired in one place");
    expect(code).toBe(1);
    expect(snapshot(root)).toEqual(before);
  });

  test("a feature wired in by one registry line can go, and the push goes on", () => {
    const root = zitaRepo(["FEA-4"], {
      "src/app/app.ts": REGISTRY,
      "src/features/health/health.ts": HEALTH,
      "src/core/status.test.ts": 'import { expect, test } from "vitest";\n\ntest("up", () => {\n  expect(1).toBe(1);\n});\n',
    });
    write(root, "src/features/health/health.ts", 'export function health(): string {\n  return "fine";\n}\n');

    const { code, stdout, stderr } = zita(root, ["check", "push"]);

    expect(`${stdout}${stderr}`).not.toContain("FEA-4");
    expect(code).toBe(0);
  });

  test("the copy is type-checked with the compiler types.compiler names, not one found in node_modules", () => {
    const root = zitaRepo(["FEA-4"], {
      "src/app/app.ts": REGISTRY,
      "src/features/health/health.ts": HEALTH,
      // A compiler package of the repo's own, which reports one error whatever it reads.
      "tools/compiler/package.json": JSON.stringify({ name: "typescript", version: "0.0.0", bin: { tsc: "tsc.js" } }),
      "tools/compiler/tsc.js": 'console.log("src/app/app.ts(1,1): error TS9999: the named compiler ran");\nprocess.exit(1);\n',
    }, ["FEA-4"]);
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { language: "typescript", typeConfig: "tsconfig.json", types: { compiler: "tools/compiler" }, installed: ["node_modules"] } } }));
    write(root, "src/features/health/health.ts", 'export function health(): string {\n  return "fine";\n}\n');

    const { code, stderr } = zita(root, ["check", "push"]);

    expect(stderr).toContain('FEA-4 · deleting feature "health" (its folders and its registry lines) breaks the rest: 1 type errors, the first: src/app/app.ts:1 the named compiler ran [TS9999]');
    expect(code).toBe(1);
  });

  test("the commit does not run it", () => {
    const root = zitaRepo(["FEA-4"], { "src/app/app.ts": REGISTRY, "src/features/health/health.ts": HEALTH, "src/core/status.ts": "export const s = 1;\n" });
    write(root, "src/core/status.ts", 'import { health } from "../features/health/health.ts";\n\nexport const s = health();\n');

    expect(zita(root, ["check", "commit"]).code).toBe(0);
  });
});

describe("TST-7 planted bugs, at push", () => {
  test("marked blocking, new lines whose bugs no test notices stop the push; the working tree is left as it was", () => {
    const root = zitaRepo(
      ["TST-7"],
      {
        "src/core/limits.ts": "export const MAX = 3;\n",
        "src/core/limits.test.ts": 'import { expect, test } from "vitest";\nimport { MAX } from "./limits.ts";\n\ntest("max", () => {\n  expect(MAX).toBe(3);\n});\n',
      },
      ["TST-7"],
    );
    write(root, "src/core/limits.ts", "export const MAX = 3;\n\nexport function isOver(count: number): boolean {\n  return count > MAX;\n}\n");
    write(
      root,
      "src/core/limits.test.ts",
      'import { expect, test } from "vitest";\nimport { isOver, MAX } from "./limits.ts";\n\ntest("max", () => {\n  expect(MAX).toBe(3);\n  isOver(10);\n});\n',
    );
    const before = snapshot(root);

    const { code, stderr } = zita(root, ["check", "push"]);

    expect(stderr).toMatch(/TST-7 · \d+ of the \d+ bugs planted in the new lines break no test \(0% caught, 80% needed\)/);
    expect(stderr).toContain("(src/core/limits.ts) → testing › A test must be able to fail");
    expect(code).toBe(1);
    expect(snapshot(root)).toEqual(before);
  });
});

describe("TST-1 and the history gates, at turn end as at push", () => {
  /** The turn end's checks on the working tree, with the name of each step they took. */
  async function turnEnd(root: string) {
    const steps: string[] = [];
    const progress = { step: <T>(name: string, work: () => Promise<T>) => (steps.push(name), work()) };
    const checked = await checkChange(root, join(root, ".zita"), "turn-end", { stateDir: makeDir("zita-state-"), progress });
    return { run: checked!.run, steps };
  }
  const shown = (findings: readonly { check: string; file?: string; message: string }[]) => findings.map(({ check, file, message }) => ({ check, file, message }));

  /** Shared code whose test reads how it is written: renaming its private helper breaks the test. */
  const GREET = 'function shout(text: string): string {\n  return text.toUpperCase();\n}\n\nexport const greet = (name: string): string => shout(name);\n';
  const GREET_TEST = 'import { expect, test } from "vitest";\nimport { greet } from "./greet.ts";\n\ntest("greets by calling shout", () => {\n  expect(String(greet)).toContain("shout(name)");\n});\n';
  const tst1Repo = () => zitaRepo(["TST-1"], { "src/core/greet.ts": GREET, "src/core/greet.test.ts": GREET_TEST, "scripts/tool.ts": "export const tool = 1;\n" });

  test("a turn end runs TST-1 when judged production code changed, and reports what push reports", async () => {
    const root = tst1Repo();
    write(root, "src/core/greet.ts", `${GREET}\nexport const wave = 1;\n`);

    const { run, steps } = await turnEnd(root);

    expect(steps).toContain("vitest, tests-before-refactor");
    expect(shown(run.findings)).toEqual([
      { check: "TST-1", file: "src/core/greet.test.ts", message: expect.stringContaining("this test passes, and fails once the private names of the changed files are renamed: greets by calling shout") },
    ]);
    const push = zita(root, ["check", "push"]);
    expect(push.stdout + push.stderr).toContain("TST-1 · this test passes, and fails once the private names of the changed files are renamed: greets by calling shout");
  });

  test("a turn end runs no TST-1 test run when only tests or files that play no role changed", async () => {
    const root = tst1Repo();
    write(root, "src/core/greet.test.ts", `${GREET_TEST}// a note\n`);
    write(root, "scripts/tool.ts", "export const tool = 2;\n");

    const { run, steps } = await turnEnd(root);

    expect(run.ran).toContain("TST-1");
    expect(steps.filter((step) => step.startsWith("vitest") || step.startsWith("TST-1 renaming"))).toEqual([]);
    expect(run.findings).toEqual([]);
  });

  test("a turn end reports a history gate as push does, on the same change", async () => {
    // Shared code written today, then mostly rewritten: DES-23.
    const root = zitaRepo(["DES-23", "FEA-5", "DES-15", "DES-22"], { "src/core/limits.ts": "export const A = 1;\nexport const B = 2;\nexport const C = 3;\nexport const D = 4;\nexport const E = 5;\n" });
    write(root, "src/core/limits.ts", "export const A = 10;\nexport const B = 20;\nexport const C = 30;\nexport const D = 40;\nexport const E = 50;\n");

    const { run } = await turnEnd(root);

    expect(run.ran).toEqual(expect.arrayContaining(["DES-23", "FEA-5", "DES-15", "DES-22"]));
    expect(shown(run.findings)).toEqual([{ check: "DES-23", file: "src/core/limits.ts", message: expect.stringContaining("this change rewrites 5 lines written less than 14 days ago") }]);
    const push = zita(root, ["check", "push"]);
    expect(push.stdout + push.stderr).toContain(`DES-23 · ${run.findings[0]!.message} (src/core/limits.ts)`);
  });
});

describe("zita check push --timings", () => {
  test("says when each step of the push starts and ends, the gates' turns in their queue included, then the longest steps; the findings and the exit code are those of a run without it", () => {
    const root = zitaRepo(
      ["FEA-4", "TST-7"],
      {
        "src/app/app.ts": REGISTRY,
        "src/features/health/health.ts": HEALTH,
        "src/core/status.ts": 'export const status = (): string => "up";\n',
      },
      ["FEA-4"],
    );
    write(root, "src/features/health/health.ts", 'export function health(): string {\n  return "fine";\n}\n');
    write(root, "src/core/status.ts", 'import { health } from "../features/health/health.ts";\n\nexport const status = (): string => health();\n');

    const timed = zita(root, ["check", "push", "--timings"]);

    const lines = timed.stderr.split("\n").filter((line) => line.startsWith("zita timings +"));
    const said = (text: string) => lines.some((line) => /^zita timings \+\d+\.\d s: /.test(line) && line.includes(text));
    expect(said("started reading the change")).toBe(true);
    expect(lines.some((line) => /finished FEA-4 on feature health, after [\d.]+ s in the gate queue in /.test(line))).toBe(true);
    expect(lines.some((line) => /finished TST-7 and DES-1, after [\d.]+ s in the gate queue in /.test(line))).toBe(true);
    expect(said("finished a copy of the working tree for FEA-4 on feature health in ")).toBe(true);
    expect(said("finished stryker, on 1 file in ")).toBe(true);
    expect(said("finished tsc, tsconfig.json in ")).toBe(true);
    expect(said("finished FEA-4 ")).toBe(true);
    expect(said("finished the code scans in ")).toBe(true);
    expect(said("finished the git, tool and gate checks in ")).toBe(true);
    expect(timed.stderr).toMatch(/zita timings: the whole run took [\d.]+ (s|min)[^\n]*; the longest steps, with when each started:\n {2}.+ from \+\d+\.\d s: the git, tool and gate checks\n/);
    expect(timed.code).toBe(1);

    // Pushed again without it, from a fresh state: the same findings, and nothing of the timings.
    rmSync(repoHome(root, env), { recursive: true, force: true });
    const plain = zita(root, ["check", "push"]);
    expect(plain.stderr).not.toContain("zita timings");
    expect(plain.code).toBe(1);
    const findings = (stderr: string) => stderr.split("\n").filter((line) => line.startsWith("- "));
    expect(findings(timed.stderr)).toEqual(findings(plain.stderr));
  });
});

describe("the copy a push gate works on, for a project whose tools sit in a virtual environment", () => {
  /**
   * A project whose tests run with a program in `.venv/`, a folder git
   * ignores, as a Python project's runner does. The program writes where it
   * ran and where it was found to the file `RAN` names, then a report where
   * the test fails, so TST-21 reruns it.
   */
  function venvRepo(installed: string[] | undefined): string {
    const root = makeDir();
    git(root, "init", "-q");
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "TST-21": { status: "applied" } } }));
    writeRoles(root, [{ name: "api", root: "api", roles: { core: { include: ["app/**"] }, test: { include: ["tests/**"] } } }]);
    const run = [".venv/bin/run-tests", "{junit}"];
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { api: { language: "python", tests: { command: run, related: [...run, "{changed}"] }, installed } } }));
    write(root, ".gitignore", ".venv\n");
    write(root, "api/app/clock.py", "def tick():\n    return 1\n");
    write(root, "api/tests/test_clock.py", "def test_ticks():\n    assert False\n");
    git(root, "add", ".");
    expect(git(root, "commit", "-qm", "start", "--no-verify").code).toBe(0);
    const report = '<testsuites><testsuite name="s"><testcase classname="tests.test_clock" name="test_ticks" time="0.001"><failure message="no">no</failure></testcase></testsuite></testsuites>';
    chmodSync(write(root, "api/.venv/bin/run-tests", `#!/bin/sh\necho "$(pwd -P) $0" >> "$RAN"\nprintf '%s' '${report}' > "$1"\n`), 0o755);
    write(root, "api/app/clock.py", "def tick():\n    return 2\n");
    return root;
  }

  test("a virtual environment the stack lists as installed is in the copy: the reruns find their program there, and run it there", () => {
    const root = venvRepo([".venv"]);
    const ran = join(makeDir("zita-ran-"), "ran.txt");

    const { code, stdout, stderr } = zita(root, ["check", "push"], { RAN: ran });

    expect(`${stdout}${stderr}`).not.toContain("did not run");
    expect(code).toBe(0);
    const [stage, ...runs] = readFileSync(ran, "utf8").trim().split("\n").map((line) => line.split(" "));
    // The stage's run in the working tree, then three reruns of the failed test, each in the copy of the project, with the program the copy holds.
    expect(stage?.[0]).toBe(join(realpathSync(root), "api"));
    expect(runs).toHaveLength(3);
    for (const [cwd = "", program = ""] of runs) {
      expect(cwd).toMatch(/\/tree-[^/]+\/api$/);
      expect(cwd.startsWith(root)).toBe(false);
      expect(program).toBe(`${cwd}/.venv/bin/run-tests`);
    }
  });

  test("while the project does not list its installed folders, the gate does not run, and the push says which setting to write", () => {
    const root = venvRepo(undefined);
    const ran = join(makeDir("zita-ran-"), "ran.txt");

    const { code, stdout, stderr } = zita(root, ["check", "push"], { RAN: ran });

    expect(code).toBe(0);
    expect(`${stdout}${stderr}`).toContain(
      "zita: 1 check did not run at this push:\n- TST-21: not set in .zita/stack.json: projects.api.installed (run the stack stage of /zita align-harness)",
    );
  });
});

describe("TST-21 reruns only the tests chosen for the change, at push", () => {
  /**
   * Two projects with the same stand-in test command: `web` names its related
   * tests, `api` does not. The command writes its project, how it was run
   * (`full` or `related`) and the first file it was given to the file `RAN`
   * names, then its report. With `flaky`, web's test fails on its first run
   * and passes after.
   */
  function twoProjects(flaky = false): string {
    const root = makeDir();
    git(root, "init", "-q");
    write(root, ".zita/zita.json", '{"version":1}');
    // TST-21 blocks by override: being off in a project still never blocks.
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "BLD-2": { status: "applied" }, "TST-21": { status: "applied", blocking: true } } }));
    const roles = { core: { include: ["src/**"] }, test: { include: ["tests/**"] } };
    writeRoles(root, [
      { name: "web", root: "web", roles },
      { name: "api", root: "api", roles },
    ]);
    const tests = (related: boolean) => ({ command: ["./run-tests", "full", "{junit}"], ...(related ? { related: ["./run-tests", "related", "{junit}", "{changed}"] } : {}) });
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { web: { tests: tests(true), installed: [] }, api: { tests: tests(false), installed: [] } } }));
    const passes = '<testsuites><testsuite name="s"><testcase classname="tests/a.test.ts" name="passes" time="0.001"/></testsuite></testsuites>';
    const fails = '<testsuites><testsuite name="s"><testcase classname="tests/a.test.ts" name="passes" time="0.001"><failure message="no">no</failure></testcase></testsuite></testsuites>';
    for (const project of ["web", "api"]) {
      const firstFails = flaky && project === "web";
      const report = firstFails ? `if [ -f "$RAN.once" ]; then printf '%s' '${passes}' > "$2"; else touch "$RAN.once"; printf '%s' '${fails}' > "$2"; fi` : `printf '%s' '${passes}' > "$2"`;
      chmodSync(write(root, `${project}/run-tests`, `#!/bin/sh\necho "${project} $1 $3" >> "$RAN"\n${report}\n`), 0o755);
      write(root, `${project}/src/a.ts`, "export const a = 1;\n");
      write(root, `${project}/tests/a.test.ts`, "export {};\n");
    }
    git(root, "add", ".");
    expect(git(root, "commit", "-qm", "start", "--no-verify").code).toBe(0);
    for (const project of ["web", "api"]) write(root, `${project}/src/a.ts`, "export const a = 2;\n");
    return root;
  }

  test("the reruns call only the related command of the project that has one; the other's full suite runs once, and the push says TST-21 is off there without blocking", () => {
    const root = twoProjects();
    const ran = join(makeDir("zita-ran-"), "ran.txt");

    const { code, stdout, stderr } = zita(root, ["check", "push"], { RAN: ran });

    expect(code).toBe(0);
    const calls = readFileSync(ran, "utf8").trim().split("\n").map((line) => line.trimEnd()).toSorted();
    // BLD-2 runs each project once; every test passed, so TST-21 reruns nothing.
    expect(calls).toEqual(["api full", "web related src/a.ts"]);
    expect(`${stdout}${stderr}`).toContain("zita: 1 check ran in part at this push:\n- TST-21: off in api: not set in .zita/stack.json: projects.api.tests.related");
    expect(`${stdout}${stderr}`).not.toContain("TST-21 ·");
  });

  test("a test that fails in the stage's run is rerun alone, three times: one that passes then is flaky, and stops the push", () => {
    const root = twoProjects(true);
    const ran = join(makeDir("zita-ran-"), "ran.txt");

    const { code, stderr } = zita(root, ["check", "push"], { RAN: ran });

    const calls = readFileSync(ran, "utf8").trim().split("\n").map((line) => line.trimEnd()).toSorted();
    // web's related command gets the changed source file once, then only the test file that failed, three times.
    expect(calls).toEqual(["api full", "web related src/a.ts", "web related tests/a.test.ts", "web related tests/a.test.ts", "web related tests/a.test.ts"]);
    expect(stderr).toContain("- TST-21 · this test passed 3 times and failed 1 times on the same code: passes. It depends on order, time or something another test left behind");
    expect(code).toBe(1);
  });
});

describe("a push reuses its checks for the same change", () => {
  const CAST_RULE = `id: no-blind-casts
check: DAT-6
roles: [domain]
language: TypeScript
message: A cast tells the compiler to stop checking. Parse or narrow the value instead.
rule:
  kind: as_expression
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const user = parse(input);
`;
  const OLD = "export const a = input as Order;\n";
  /** A person in a terminal outside pi. */
  const outside: NodeJS.ProcessEnv = { PI_CODING_AGENT: undefined };
  const REUSED = /^zita: push checks reused from \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(same change, checks unchanged\)$/m;

  function commitAll(root: string, message: string): void {
    git(root, "add", "-A");
    expect(git(root, "commit", "-qm", message, "--no-verify").code).toBe(0);
  }

  /**
   * A repo whose push runs the cast rule (DAT-6) and the tests (BLD-2): a
   * stand-in test command writes a line to the file `ran` names each time it
   * runs. The baseline is recorded on `main`, then a teammate's cast lands
   * there (drift: the push runs the rule on a copy of the base commit), and
   * the branch `work` changes `src/orders.ts`, committed.
   */
  function branchRepo(): { root: string; ran: string; push: (cli?: string) => ReturnType<typeof run>; runs: () => number } {
    const root = makeDir();
    const ran = join(makeDir("zita-ran-"), "ran.txt");
    writeFileSync(ran, "");
    git(root, "init", "-q");
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "DAT-6": { status: "applied", blocking: true }, "BLD-2": { status: "applied" } } }));
    write(root, ".zita/rules/casts.yml", CAST_RULE);
    writeRoles(root);
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { tests: { command: ["./run-tests", "{junit}"] }, installed: [] } }, files: { lockfiles: [] } }));
    const report = '<testsuites><testsuite name="s"><testcase classname="t" name="passes" time="0.001"/></testsuite></testsuites>';
    chmodSync(write(root, "run-tests", `#!/bin/sh\necho ran >> "$RAN"\nprintf '%s' '${report}' > "$1"\n`), 0o755);
    write(root, "src/orders.ts", OLD);
    commitAll(root, "start");
    expect(zita(root, ["baseline", "--quiet"], { ...outside, RAN: ran }).code).toBe(0);
    commitAll(root, "baseline");
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);
    commitAll(root, "a teammate's cast");
    git(root, "checkout", "-q", "-b", "work");
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = 1;\n`);
    commitAll(root, "work");
    const push = (cli = CLI) => run(process.execPath, [cli, "check", "push"], root, { ...outside, RAN: ran });
    const runs = () => readFileSync(ran, "utf8").split("\n").filter((line) => line !== "").length;
    return { root, ran, push, runs };
  }

  /** Moves `main` on with a commit that changes `files`, and rebases `work` onto it. */
  function rebaseOnto(root: string, files: Record<string, string>): void {
    git(root, "checkout", "-q", "main");
    for (const [path, content] of Object.entries(files)) write(root, path, content);
    commitAll(root, "upstream");
    git(root, "checkout", "-q", "work");
    expect(git(root, "rebase", "-q", "main").code).toBe(0);
  }

  test("the same change pushed twice runs the checks once: the second push says it reused them, and runs nothing", () => {
    const { push, runs } = branchRepo();

    const first = push();
    expect(first.code).toBe(0);
    expect(first.stderr).toContain("zita check: first check of base");
    expect(first.stderr).not.toMatch(REUSED);
    const ranOnce = runs();
    expect(ranOnce).toBeGreaterThan(0);

    const second = push();
    expect(second.code).toBe(0);
    expect(second.stderr).toMatch(REUSED);
    expect(second.stderr).not.toContain("first check of base");
    expect(runs()).toBe(ranOnce);
    // What the first push printed, the second prints too.
    expect(second.stdout).toBe(first.stdout);
  });

  test("after a rebase onto a base that moved without touching the branch's files, the push reuses the result and runs nothing on the new base", () => {
    const { root, push, runs } = branchRepo();
    expect(push().code).toBe(0);
    const ranOnce = runs();
    const oldBase = git(root, "merge-base", "HEAD", "main").stdout.trim();

    rebaseOnto(root, { "docs/notes.md": "upstream notes\n" });
    expect(git(root, "merge-base", "HEAD", "main").stdout.trim()).not.toBe(oldBase);

    const again = push();
    expect(again.code).toBe(0);
    expect(again.stderr).toMatch(REUSED);
    expect(again.stderr).not.toContain("first check of base");
    expect(runs()).toBe(ranOnce);
    // Nothing ran on the new base commit.
    const keptIn = baseRunsHome(root, join(root, ".zita"), env);
    expect(existsSync(join(keptIn, baseRunFile(oldBase)))).toBe(true);
    expect(existsSync(join(keptIn, baseRunFile(git(root, "merge-base", "HEAD", "main").stdout.trim())))).toBe(false);
  });

  test("a change to the branch's files reruns the checks", () => {
    const { root, push, runs } = branchRepo();
    expect(push().code).toBe(0);
    const ranOnce = runs();

    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = 2;\n`);
    const again = push();
    expect(again.code).toBe(0);
    expect(again.stderr).not.toMatch(REUSED);
    expect(runs()).toBeGreaterThan(ranOnce);
  });

  test("a change to .zita/ that came with a rebase reruns the checks, though the branch's files are the same", () => {
    const { root, push, runs } = branchRepo();
    expect(push().code).toBe(0);
    const ranOnce = runs();

    rebaseOnto(root, { ".zita/zita.json": '{ "version": 1 }\n' });
    const again = push();
    expect(again.code).toBe(0);
    expect(again.stderr).not.toMatch(REUSED);
    expect(runs()).toBeGreaterThan(ranOnce);
  });

  test("another version of zita reruns the checks", () => {
    const { push, runs } = branchRepo();
    // A copy of the built zita, whose version can change.
    const copy = makeDir("zita-copy-");
    cpSync(join(ZITA, "dist"), join(copy, "dist"), { recursive: true });
    cpSync(join(ZITA, "package.json"), join(copy, "package.json"));
    for (const folder of ["node_modules", "paradigms", "skills", "fonts"]) if (existsSync(join(ZITA, folder))) symlinkSync(join(ZITA, folder), join(copy, folder));
    const copyCli = join(copy, "dist/cli.js");
    expect(push(copyCli).code).toBe(0);
    expect(push(copyCli).stderr).toMatch(REUSED);
    const ranTwice = runs();

    const manifest = JSON.parse(readFileSync(join(copy, "package.json"), "utf8")) as { version: string };
    writeFileSync(join(copy, "package.json"), JSON.stringify({ ...manifest, version: `${manifest.version}-next` }));
    const again = push(copyCli);
    expect(again.code).toBe(0);
    expect(again.stderr).not.toMatch(REUSED);
    expect(runs()).toBeGreaterThan(ranTwice);
  });

  test("a reused run reads the disputes anew: a cast a person waived since is a note, and the push goes on", async () => {
    const { root, push, runs } = branchRepo();
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = input as Line;\n`);
    commitAll(root, "a new cast");
    const blocked = push();
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain("zita stopped the push: the checks found 1 blocking problem.");
    const ranOnce = runs();

    await recordDispute(repoHome(root, env), {
      source: "rule",
      check: "DAT-6",
      file: "src/orders.ts",
      subjectHash: subjectKey(flaggedCode("input as Line")),
      text: "input as Line",
      title: "DAT-6 No blind casts",
      reason: "the caller parses it",
    });
    const id = (JSON.parse(zita(root, ["disputes", "--json"], outside).stdout) as { id: string }[])[0]!.id;
    expect(zita(root, ["disputes", "waive", id, "the", "caller", "parses", "it"], outside).code).toBe(0);

    const again = push();
    expect(again.stderr).toMatch(REUSED);
    expect(runs()).toBe(ranOnce);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("zita: the push checks passed, with 1 note:");
    expect(again.stdout).toContain("Waived by the person");
  });
});
