/**
 * Command seam: the turn-end engine runs the tool-backed checks on temporary
 * git repos (`turn-end-check.ts`), with real tools: the repo's own vitest and
 * pytest, and the gitleaks on this machine.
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
import { checkAtTurnEnd } from "./turn-end-check.ts";

const ZITA = resolve(dirname(fileURLToPath(import.meta.url)), "..");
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
/** The turn-end checks on the working tree of `root`, outside pi, with `extra` in the environment. */
const checkTurnEnd = (root: string, extra: NodeJS.ProcessEnv = {}) => checkAtTurnEnd(root, { ...env, ...extra });

/** A committed repo with zita on, `checks` applied and blocking, and domain code under `src/` with its tests. */
function zitaRepo(checks: string[], files: Record<string, string> = {}): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  // Marked blocking: these tests are about what sends the agent back.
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

  test("a new line no test runs is reported, and blocks", async () => {
    const root = vitestRepo();
    write(root, "src/clock.ts", "export function tick(): number {\n  return 1;\n}\n\nexport function tock(): number {\n  return 2;\n}\n");

    const { blocked, text } = await checkTurnEnd(root);

    expect(text).toContain("TST-8 · 1 new statements are not run by any test (lines 6). Add the case that reaches them, or delete them (src/clock.ts) → testing › A test must be able to fail");
    expect(text).not.toContain("BLD-2");
    expect(blocked).toBe(true);
  });

  test("a failing test it affects blocks", async () => {
    const root = vitestRepo();
    write(root, "src/clock.ts", "export function tick(): number {\n  return 2;\n}\n");

    const { blocked, text } = await checkTurnEnd(root);

    expect(text).toContain("BLD-2 · test failed: ticks. AssertionError: expected 2 to be 1");
    expect(text).toContain("(src/clock.test.ts) → quality-check › Fixing, not passing");
    expect(blocked).toBe(true);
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

describe("a Python project's tests, with the repo's own test command", () => {
  /** A repo whose tests run with pytest and coverage.py, given in `.zita/stack.json` with no related tests: pytest cannot pick them. */
  function pytestRepo(): string {
    return zitaRepo(["BLD-2", "TST-8"], {
      ".gitignore": ".pytest_cache\n__pycache__\n.coverage\n",
      ".zita/roles.json": JSON.stringify({
        projects: [{ name: "app", root: ".", roles: { domain: { include: ["app/**/*.py"] }, test: { include: ["tests/**/*.py"] } } }],
      }),
      ".zita/stack.json": JSON.stringify({
        version: 1,
        projects: { app: { language: "python", tests: { command: ["python3", "-m", "pytest", "-q", "--junitxml={junit}", "--cov=app", "--cov-report=lcov:{lcov}"] } } },
      }),
      "app/__init__.py": "",
      "app/clock.py": "def tick():\n    return 1\n",
      "tests/__init__.py": "",
      "tests/test_clock.py": "from app.clock import tick\n\n\ndef test_ticks():\n    assert tick() == 1\n",
    });
  }

  test("with no related tests zita runs none: the full suite is CI's, and the checks that read the tests say which setting is missing", async () => {
    const root = pytestRepo();
    write(root, "app/clock.py", "def tick():\n    return 2\n");

    const { blocked, text } = await checkTurnEnd(root);

    expect(blocked).toBe(false);
    expect(text).toBe(
      [
        "2 checks did not run:",
        "- BLD-2: not set in .zita/stack.json: projects.app.tests.related (run the stack stage of /zita align-harness)",
        "- TST-8: not set in .zita/stack.json: projects.app.tests.related (run the stack stage of /zita align-harness)",
      ].join("\n"),
    );
    // pytest leaves its cache wherever it runs.
    expect(existsSync(join(root, ".pytest_cache"))).toBe(false);
  });
});

describe("secrets", () => {
  const SECRET = 'export const key = "AKIAIOSFODNN7EXAMPLA";\n';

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

  test.skipIf(GITLEAKS === null)("a turn end reads the repo's own gitleaks config", async () => {
    const root = zitaRepo(["PRD-13"], { ".gitleaks.toml": "[extend]\nuseDefault = true\n\n[allowlist]\npaths = ['''src/fixture\\.ts''']\n" });
    write(root, "src/fixture.ts", SECRET);
    write(root, "src/token.ts", SECRET);

    const run = await turnEnd(root);

    expect(run.findings.map(({ file }) => file)).toEqual(["src/token.ts"]);
  });

  test("with no gitleaks on the machine, the check is off and the turn end says so", async () => {
    const root = zitaRepo(["PRD-13", "DES-20"]);
    write(root, "src/token.ts", SECRET);

    // Only git's own folder on PATH: no gitleaks.
    const gitDir = dirname(spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim());
    const { blocked, text } = await checkTurnEnd(root, { PATH: gitDir });

    expect(blocked).toBe(false);
    expect(text).toContain("1 check did not run:\n- PRD-13: gitleaks is not on this machine. Install: brew install gitleaks");
    expect(loggedRuns(root).at(-1)).toMatchObject({ stage: "turn-end", outcome: "clean", unavailable: [{ check: "PRD-13" }] });
  });
});
