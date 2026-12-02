/**
 * Command seam: zita's built command runs the push gates on temporary git
 * repos, with real tools: zita's own vitest, TypeScript and Stryker stand in
 * for the repo's. Each gate works on a copy of the tree, so the working tree
 * is the same, byte for byte, after the run.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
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

function run(command: string, args: readonly string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}
const git = (cwd: string, ...args: string[]) => run("git", args, cwd);
const zita = (cwd: string, args: string[]) => run(process.execPath, [CLI, ...args], cwd);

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

/** A committed repo with zita on, `checks` applied, zita's node_modules standing in for the repo's. */
function zitaRepo(checks: string[], files: Record<string, string>): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(checks.map((id) => [id, { status: "applied" }])) }));
  writeRoles(root, [PROJECT]);
  // The repo's own compiler: zita's install, linked below, stands in for it.
  write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { language: "typescript", typeConfig: "tsconfig.json", types: { compiler: "node_modules/typescript" } } } }));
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
  test("a feature shared code depends on stops the push, and the working tree is left as it was", () => {
    const root = zitaRepo(["FEA-4"], {
      "src/app/app.ts": REGISTRY,
      "src/features/health/health.ts": HEALTH,
      "src/core/status.ts": 'export const status = (): string => "up";\n',
    });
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
    });
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { language: "typescript", typeConfig: "tsconfig.json", types: { compiler: "tools/compiler" } } } }));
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
  test("new lines whose bugs no test notices stop the push; the working tree is left as it was", () => {
    const root = zitaRepo(["TST-7"], {
      "src/core/limits.ts": "export const MAX = 3;\n",
      "src/core/limits.test.ts": 'import { expect, test } from "vitest";\nimport { MAX } from "./limits.ts";\n\ntest("max", () => {\n  expect(MAX).toBe(3);\n});\n',
    });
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
