/**
 * Command seam: zita's built command runs the push gates on temporary git
 * repos, with real tools: zita's own vitest, TypeScript and Stryker stand in
 * for the repo's. Each gate works on a copy of the tree, so the working tree
 * is the same, byte for byte, after the run.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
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

describe("the copy a push gate works on, for a project whose tools sit in a virtual environment", () => {
  /**
   * A project whose tests run with a program in `.venv/`, a folder git
   * ignores, as a Python project's runner does. The program writes where it
   * ran and where it was found to the file `RAN` names, then a passing report.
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
    git(root, "add", ".");
    expect(git(root, "commit", "-qm", "start", "--no-verify").code).toBe(0);
    const report = '<testsuites><testsuite name="s"><testcase classname="tests.test_clock" name="test_ticks" time="0.001"/></testsuite></testsuites>';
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
    const runs = readFileSync(ran, "utf8").trim().split("\n").map((line) => line.split(" "));
    // Three reruns, each in the copy of the project, with the program the copy holds.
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
   * tests, `api` does not. The command writes its project and how it was run
   * (`full` or `related`) to the file `RAN` names, then a passing report.
   */
  function twoProjects(): string {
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
    const report = '<testsuites><testsuite name="s"><testcase classname="t" name="passes" time="0.001"/></testsuite></testsuites>';
    for (const project of ["web", "api"]) {
      chmodSync(write(root, `${project}/run-tests`, `#!/bin/sh\necho "${project} $1" >> "$RAN"\nprintf '%s' '${report}' > "$2"\n`), 0o755);
      write(root, `${project}/src/a.ts`, "export const a = 1;\n");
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
    const calls = readFileSync(ran, "utf8").trim().split("\n").toSorted();
    // BLD-2 runs each project once; TST-21 reruns web's related tests three times, and nothing of api.
    expect(calls).toEqual(["api full", "web related", "web related", "web related", "web related"]);
    expect(`${stdout}${stderr}`).toContain("zita: 1 check ran in part at this push:\n- TST-21: off in api: not set in .zita/stack.json: projects.api.tests.related");
    expect(`${stdout}${stderr}`).not.toContain("TST-21 ·");
  });
});
