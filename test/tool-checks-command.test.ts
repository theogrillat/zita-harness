/**
 * Command seam: zita's built command runs the tool-backed checks on
 * temporary git repos, with real tools: the repo's own vitest, and the
 * gitleaks on this machine through a real `git commit`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { repoHome } from "../src/home.ts";
import { checkChange } from "../src/turn-end/check-change.ts";
import { FINDINGS_LOG } from "../src/turn-end/log.ts";
import { which } from "../src/tools.ts";
import { makeDir, write, writeRoles, writeVitestTests } from "./helpers.ts";

const ZITA = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ZITA, "dist/cli.js");
const GITLEAKS = await which("gitleaks", process.env);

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

/** A committed repo with zita on, `checks` applied and blocking, and domain code under `src/` with its tests. */
function zitaRepo(checks: string[], files: Record<string, string> = {}): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  // Marked blocking: these tests are about what stops git.
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(checks.map((id) => [id, { status: "applied", blocking: true }])) }));
  writeRoles(root);
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  git(root, "add", ".");
  expect(git(root, "commit", "-qm", "start", "--no-verify").code).toBe(0);
  return root;
}

function loggedRuns(root: string): { stage: string; outcome: string; ran: string[]; unavailable: { check: string }[] }[] {
  return readFileSync(join(repoHome(root, env), FINDINGS_LOG), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; stage: string; outcome: string; ran: string[]; unavailable: { check: string }[] })
    .filter((record) => record.type === "run");
}

describe("the affected tests, with the repo's own vitest", () => {
  /** A repo whose tests run with vitest: zita's own install stands in for the repo's. */
  function vitestRepo(): string {
    const root = zitaRepo(["BLD-2", "TST-8"], {
      ".gitignore": "node_modules\n",
      "package.json": JSON.stringify({ type: "module", devDependencies: { vitest: "*", "@vitest/coverage-v8": "*" } }),
      "src/clock.ts": "export function tick(): number {\n  return 1;\n}\n",
      "src/clock.test.ts": 'import { expect, test } from "vitest";\nimport { tick } from "./clock.ts";\n\ntest("ticks", () => {\n  expect(tick()).toBe(1);\n});\n',
    });
    symlinkSync(join(ZITA, "node_modules"), join(root, "node_modules"));
    // pigen's vitest commands, for the one project at the root.
    writeVitestTests(root);
    return root;
  }

  test("a new line no test runs is reported, and blocks the push", () => {
    const root = vitestRepo();
    write(root, "src/clock.ts", "export function tick(): number {\n  return 1;\n}\n\nexport function tock(): number {\n  return 2;\n}\n");

    const { code, stderr } = zita(root, ["check", "push"]);

    expect(stderr).toContain("TST-8 · 1 new statements are not run by any test (lines 6). Add the case that reaches them, or delete them (src/clock.ts) → testing › A test must be able to fail");
    expect(stderr).not.toContain("BLD-2");
    expect(code).toBe(1);
  });

  test("a failing test it affects blocks the push; the commit does not run tests", () => {
    const root = vitestRepo();
    write(root, "src/clock.ts", "export function tick(): number {\n  return 2;\n}\n");

    expect(zita(root, ["check", "commit"]).code).toBe(0);
    const { code, stderr } = zita(root, ["check", "push"]);

    expect(stderr).toContain("BLD-2 · test failed: ticks. AssertionError: expected 2 to be 1");
    expect(stderr).toContain("(src/clock.test.ts) → quality-check › Fixing, not passing");
    expect(code).toBe(1);
  });
});

describe("the affected tests, with a runner rooted above the project's root", () => {
  /** A repo whose project is rooted at `src/`, and runs vitest from there with `--root ..`: the runner resolves paths from the repo's root. */
  function rootedAboveRepo(changed: string): string {
    const vitest = (...args: string[]) => ["../node_modules/.bin/vitest", ...args, "--root", "..", "--reporter=junit", "--outputFile.junit={junit}"];
    const root = zitaRepo(["BLD-2"], {
      ".gitignore": "node_modules\n",
      "package.json": JSON.stringify({ type: "module", devDependencies: { vitest: "*" } }),
      ".zita/roles.json": JSON.stringify({
        projects: [{ name: "app", root: "src", roles: { domain: { include: ["**/*.ts"], exclude: ["**/*.test.ts"] }, test: { include: ["**/*.test.ts"] } } }],
      }),
      ".zita/stack.json": JSON.stringify({
        version: 1,
        projects: { app: { tests: { command: vitest("run"), related: vitest("related", "--run", changed, "--passWithNoTests") } } },
        files: { lockfiles: [] },
      }),
      "src/clock.ts": "export function tick(): number {\n  return 1;\n}\n",
      "src/clock.test.ts": 'import { expect, test } from "vitest";\nimport { tick } from "./clock.ts";\n\ntest("ticks", () => {\n  expect(tick()).toBe(1);\n});\n',
    });
    symlinkSync(join(ZITA, "node_modules"), join(root, "node_modules"));
    write(root, "src/clock.ts", "export function tick(): number {\n  return 2;\n}\n");
    return root;
  }
  const failed = async (root: string) =>
    (await checkChange(root, join(root, ".zita"), "turn-end", { stateDir: makeDir("zita-state-") }))!.run.findings.filter((found) => found.check === "BLD-2");

  test("{changedAbsolute} finds the test a change breaks at turn end, where {changed} finds none", async () => {
    expect(await failed(rootedAboveRepo("{changedAbsolute}"))).toEqual([expect.objectContaining({ blocking: true, message: expect.stringContaining("test failed: ticks") })]);
    // Paths from the project's root do not resolve from the runner's: it runs no test, and says nothing.
    expect(await failed(rootedAboveRepo("{changed}"))).toEqual([]);
  });
});

/** Whether this machine's `python3` has pytest and its coverage plugin: the Python tests need both. */
const PYTEST = spawnSync("python3", ["-c", "import pytest, pytest_cov"], { encoding: "utf8" }).status === 0;

describe("a Python project's tests, with the repo's own test command", () => {
  /** A repo whose tests run with pytest and coverage.py, given in `.zita/stack.json`. */
  function pytestRepo(): string {
    const root = zitaRepo(["BLD-2", "TST-8", "TST-19", "TST-21"], {
      ".gitignore": ".pytest_cache\n__pycache__\n.coverage\n",
      ".zita/roles.json": JSON.stringify({
        projects: [{ name: "app", root: ".", roles: { domain: { include: ["app/**/*.py"] }, test: { include: ["tests/**/*.py"] } } }],
      }),
      ".zita/stack.json": JSON.stringify({
        version: 1,
        projects: {
          // pytest cannot pick the tests a change affects: no related, so the full suite at push only.
          app: { language: "python", tests: { command: ["python3", "-m", "pytest", "-q", "--junitxml={junit}", "--cov=app", "--cov-report=lcov:{lcov}"] } },
        },
      }),
      "app/__init__.py": "",
      "app/clock.py": "def tick():\n    return 1\n",
      "tests/__init__.py": "",
      "tests/test_clock.py": "from app.clock import tick\n\n\ndef test_ticks():\n    assert tick() == 1\n",
    });
    return root;
  }

  test.skipIf(!PYTEST)("a failing test and a new line no test runs block the push, read from JUnit XML and LCOV", () => {
    const root = pytestRepo();
    write(root, "app/clock.py", "def tick():\n    return 2\n\n\ndef tock():\n    return 3\n");

    const { code, stderr } = zita(root, ["check", "push"]);

    expect(stderr).toContain("BLD-2 · test failed: test_ticks. assert 2 == 1 (tests/test_clock.py) → quality-check › Fixing, not passing");
    expect(stderr).toContain("TST-8 · 1 new statements are not run by any test (lines 6). Add the case that reaches them, or delete them (app/clock.py)");
    expect(code).toBe(1);
    // TST-21 never reruns a full suite: with no related tests, it is off.
    expect(loggedRuns(root).at(-1)).toMatchObject({
      stage: "push",
      outcome: "blocked",
      unavailable: [{ check: "TST-21", reason: expect.stringContaining("not set in .zita/stack.json: projects.app.tests.related") }],
      ran: expect.arrayContaining(["BLD-2", "TST-8", "TST-19"]),
    });
  });

  test.skipIf(!PYTEST)("the turn end and the commit run no test", async () => {
    const root = pytestRepo();
    write(root, "app/clock.py", "def tick():\n    return 2\n");

    const turnEnd = await checkChange(root, join(root, ".zita"), "turn-end", { stateDir: makeDir("zita-state-") });
    expect(turnEnd!.run.ran).not.toContain("BLD-2");
    expect(turnEnd!.run.unavailable).toEqual([]);
    expect(zita(root, ["check", "commit"]).code).toBe(0);
    // pytest leaves its cache wherever it runs.
    expect(existsSync(join(root, ".pytest_cache"))).toBe(false);

    expect(zita(root, ["check", "push"]).code).toBe(1);
    expect(existsSync(join(root, ".pytest_cache"))).toBe(true);
  });
});

describe("secrets", () => {
  const SECRET = 'export const key = "AKIAIOSFODNN7EXAMPLA";\n';

  test.skipIf(GITLEAKS === null)("stop a real commit through zita's hook, with gitleaks on the machine", () => {
    const root = zitaRepo(["PRD-13"]);
    expect(zita(root, ["hooks", "install"]).code).toBe(0);
    write(root, "src/token.ts", SECRET);
    git(root, "add", "src/token.ts");

    const commit = git(root, "commit", "-qm", "add a token");

    expect(commit.code).not.toBe(0);
    expect(commit.stderr).toContain("zita stopped the commit");
    expect(commit.stderr).toMatch(/PRD-13 · a secret is about to be committed \(aws-access-token: .*\(src\/token\.ts:1\) → outside-services › Secrets stay secret/);
    expect(git(root, "log", "--oneline").stdout.trim().split("\n")).toHaveLength(1);
  });

  test.skipIf(GITLEAKS === null)("stop a real commit for a secret in a file the role map says no check reads", () => {
    const root = zitaRepo(["PRD-13"]);
    write(root, ".zita/roles.json", JSON.stringify({ unread: ["src/vendor/**"], projects: [{ name: "app", root: ".", roles: { domain: { include: ["src/**/*.ts"] } } }] }));
    git(root, "add", ".zita");
    expect(git(root, "commit", "-qm", "unread", "--no-verify").code).toBe(0);
    expect(zita(root, ["hooks", "install"]).code).toBe(0);
    write(root, "src/vendor/token.ts", SECRET);
    git(root, "add", "src/vendor/token.ts");

    const commit = git(root, "commit", "-qm", "vendor a token");

    expect(commit.code).not.toBe(0);
    expect(commit.stderr).toMatch(/PRD-13 · a secret is about to be committed \(aws-access-token: .*\(src\/vendor\/token\.ts:1\)/);
  });

  const turnEnd = async (root: string) => (await checkChange(root, join(root, ".zita"), "turn-end", { stateDir: makeDir("zita-state-") }))!.run;

  test.skipIf(GITLEAKS === null)("a turn end reports a secret on its file and line, in the changed file as it is now, staged or not", async () => {
    const root = zitaRepo(["PRD-13"], { "src/config.ts": 'export const region = "eu";\n' });
    write(root, "src/config.ts", `export const region = "eu";\n\n${SECRET}`);
    write(root, "src/token.ts", SECRET);

    const run = await turnEnd(root);

    expect(run.ran).toContain("PRD-13");
    expect(run.findings.map(({ check, file, line, message }) => ({ check, file, line, message }))).toEqual([
      { check: "PRD-13", file: "src/config.ts", line: 3, message: expect.stringMatching(/^a changed file holds a secret \(aws-access-token: /) },
      { check: "PRD-13", file: "src/token.ts", line: 1, message: expect.stringMatching(/^a changed file holds a secret \(aws-access-token: /) },
    ]);
  });

  test.skipIf(GITLEAKS === null)("a turn end scans only the changed files, reads a file no check reads, and skips a deleted one", async () => {
    const root = zitaRepo(["PRD-13"], { "src/old.ts": SECRET, "src/gone.ts": SECRET });
    write(root, ".zita/roles.json", JSON.stringify({ unread: ["src/vendor/**"], projects: [{ name: "app", root: ".", roles: { domain: { include: ["src/**/*.ts"] } } }] }));
    git(root, "add", ".zita");
    expect(git(root, "commit", "-qm", "unread", "--no-verify").code).toBe(0);
    rmSync(join(root, "src/gone.ts"));
    write(root, "src/vendor/token.ts", SECRET);

    const run = await turnEnd(root);

    // src/old.ts is unchanged: its secret is not the change's.
    expect(run.findings.map(({ file, line }) => ({ file, line }))).toEqual([{ file: "src/vendor/token.ts", line: 1 }]);
  });

  test.skipIf(GITLEAKS === null)("a turn end reads the repo's own gitleaks config, as the commit does", async () => {
    const root = zitaRepo(["PRD-13"], { ".gitleaks.toml": "[extend]\nuseDefault = true\n\n[allowlist]\npaths = ['''src/fixture\\.ts''']\n" });
    write(root, "src/fixture.ts", SECRET);
    write(root, "src/token.ts", SECRET);

    const run = await turnEnd(root);

    expect(run.findings.map(({ file }) => file)).toEqual(["src/token.ts"]);
  });

  test("with no gitleaks on the machine, the check is off and the commit says so", () => {
    const root = zitaRepo(["PRD-13", "DES-20"]);
    write(root, "src/token.ts", SECRET);
    git(root, "add", "src/token.ts");

    // Only git's own folder on PATH: no gitleaks.
    const gitDir = dirname(spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim());
    const { code, stdout } = zita(root, ["check", "commit"], { PATH: gitDir });

    expect(code).toBe(0);
    expect(stdout).toContain("zita: 1 check did not run at this commit:\n- PRD-13: gitleaks is not on this machine. Install: brew install gitleaks");
    expect(loggedRuns(root).at(-1)).toMatchObject({ stage: "commit", outcome: "clean", unavailable: [{ check: "PRD-13" }] });
  });
});
