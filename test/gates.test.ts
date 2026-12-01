/**
 * Command seam: the rules, lint and type check run again at commit and push,
 * on code that never went through pi's tools. Real `git commit` and
 * `zita check` run the built zita on temporary repos.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { repoHome } from "../src/home.ts";
import { DISPUTES_FILE, recordDispute } from "../src/turn-end/disputes.ts";
import { FINDINGS_LOG } from "../src/turn-end/log.ts";
import { makeDir, write, writeRoles } from "./helpers.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");

/** git and zita run with no user or system git config, and zita's files in a throwaway folder. */
const home = makeDir("zita-home-");
const globalConfig = join(home, "gitconfig");
writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
const env = { ...process.env, ZITA_HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" };

function run(command: string, args: readonly string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}
const git = (cwd: string, ...args: string[]) => run("git", args, cwd);
const zita = (cwd: string, ...args: string[]) => run(process.execPath, [CLI, ...args], cwd);

const castRule = `id: no-blind-casts
check: DAT-6
roles: [domain]
language: TypeScript
message: A cast tells the compiler to stop checking. Parse or narrow the value instead.
rule:
  kind: as_expression
  not:
    pattern: $VALUE as const
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const sizes = [1, 2] as const;
`;

/** A repo with zita on, only `checks` applied, `.zita/` files and `files` committed as the base. */
function zitaRepo(checks: readonly string[], zitaFiles: Record<string, string>, files: Record<string, string> = {}, projects?: unknown[]): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(checks.map((id) => [id, { status: "applied" }])) }));
  writeRoles(root, projects);
  for (const [path, content] of Object.entries(zitaFiles)) write(root, `.zita/${path}`, content);
  for (const [path, content] of Object.entries({ "src/clock.ts": "export const now = () => 0;\n", ...files })) write(root, path, content);
  git(root, "add", ".");
  expect(git(root, "commit", "-qm", "start", "--no-verify").code).toBe(0);
  return root;
}

function commit(root: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  git(root, "add", ".");
  return git(root, "commit", "-qm", "change");
}

const loggedRuns = (root: string) =>
  readFileSync(join(repoHome(root, env), FINDINGS_LOG), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line["type"] === "run");

describe("a rule broken outside pi", () => {
  test("stops the commit, with the rule's check, message, place and skill", () => {
    const root = zitaRepo(["DAT-6"], { "rules/casts.yml": castRule });
    zita(root, "hooks", "install");

    // Written to disk by hand, never through pi's write or edit.
    const { code, stderr } = commit(root, { "src/user.ts": "export const sizes = [1] as const;\nexport const user = input as User;\n" });

    expect(code).not.toBe(0);
    expect(stderr).toContain("zita stopped the commit: the checks found 1 blocking problem.");
    expect(stderr).toContain(
      "- DAT-6 · No blind casts: A cast tells the compiler to stop checking. Parse or narrow the value instead. (rule no-blind-casts: `input as User`) (src/user.ts:2) → choose-the-right-state",
    );
    expect(git(root, "log", "--format=%s").stdout).toBe("start\n");
    expect(loggedRuns(root).at(-1)).toMatchObject({ stage: "commit", outcome: "blocked", ran: ["DAT-6"] });
  });

  test("stops the commit on a Python file, through a rule written for Python", () => {
    const pythonRule = `id: no-typing-cast
check: DAT-6
roles: [domain]
language: Python
message: A cast tells the type checker to stop checking. Parse or narrow the value instead.
rule:
  pattern: cast($TYPE, $VALUE)
fixtures:
  invalid:
    - user = cast(User, data)
  valid:
    - user = User.model_validate(data)
`;
    const project = { name: "api", root: ".", roles: { domain: { include: ["app/**/*.py"] } } };
    const root = zitaRepo(["DAT-6"], { "rules/casts.yml": pythonRule }, {}, [project]);
    zita(root, "hooks", "install");

    const { code, stderr } = commit(root, { "app/users.py": "from typing import cast\n\nuser = cast(User, data)\n" });

    expect(code).not.toBe(0);
    expect(stderr).toContain(
      "- DAT-6 · No blind casts: A cast tells the type checker to stop checking. Parse or narrow the value instead. (rule no-typing-cast: `cast(User, data)`) (app/users.py:3) → choose-the-right-state",
    );
  });

  test("does not stop it when the rule's ID is not applied", () => {
    const root = zitaRepo(["DES-20"], { "rules/casts.yml": castRule });
    zita(root, "hooks", "install");

    expect(commit(root, { "src/user.ts": "export const user = input as User;\n" }).code).toBe(0);
  });

  test("reads only the files the change touched", () => {
    // The cast was there before: the change does not touch its file.
    const root = zitaRepo(["DAT-6"], { "rules/casts.yml": castRule }, { "src/old.ts": "export const old = input as Old;\n" });

    write(root, "src/new.ts", "export const fresh = 1;\n");
    expect(zita(root, "check", "commit")).toMatchObject({ code: 0 });
  });
});

describe("lint broken outside pi", () => {
  test("stops the push, through the same lint mapping as each edit", () => {
    const root = zitaRepo(["PRD-14"], { "lint.json": JSON.stringify({ rules: { noConsole: { check: "PRD-14" } } }) });
    // Work on a branch, so the push carries the commit.
    git(root, "switch", "-qc", "work");
    write(root, "src/user.ts", "export function show(name: string): void {\n  console.log(name);\n}\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", "skip the commit check", "--no-verify");

    const { code, stderr } = zita(root, "check", "push");

    expect(code).toBe(1);
    expect(stderr).toContain("zita stopped the push: the checks found 1 blocking problem.");
    expect(stderr).toContain("- PRD-14 · Structured logs: Don't use console. (lint noConsole: `console.log`) (src/user.ts:2) → server-use-case");
  });
});

/** Two projects, `packages/shared` and `apps/web`, the web app using the shared package's `total`. */
const twoProjects = {
  "packages/shared/package.json": JSON.stringify({ name: "@demo/shared" }),
  "packages/shared/tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: "esnext", moduleResolution: "bundler" }, include: ["src"] }),
  "packages/shared/src/total.ts": "export function total(items: number[]): number {\n  return items.reduce((sum, item) => sum + item, 0);\n}\n",
  "apps/web/package.json": JSON.stringify({ name: "@demo/web", dependencies: { "@demo/shared": "*" } }),
  "apps/web/tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: "esnext", moduleResolution: "bundler" }, include: ["src"] }),
  "apps/web/src/cart.ts": 'import { total } from "../../../packages/shared/src/total";\n\nexport const sum: number = total([1, 2]);\n',
  "apps/admin/package.json": JSON.stringify({ name: "@demo/admin" }),
  "apps/admin/tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }),
  "apps/admin/src/panel.ts": "export const panel = 1;\n",
};
const projects = [
  { name: "shared", root: "packages/shared", roles: { platform: { include: ["src/**"] } } },
  { name: "web", root: "apps/web", roles: { feature: { include: ["src/**"] } } },
  { name: "admin", root: "apps/admin", roles: { feature: { include: ["src/**"] } } },
];

describe("a type error outside pi", () => {
  test("in a second project, caused by a change to a shared package, stops the commit", () => {
    const root = zitaRepo(["BLD-1"], {}, twoProjects, projects);
    zita(root, "hooks", "install");

    // Only the shared package changes; the error it causes is in the web app.
    const { code, stderr } = commit(root, {
      "packages/shared/src/total.ts": "export function total(items: number[]): string {\n  return items.join(\",\");\n}\n",
    });

    expect(code).not.toBe(0);
    expect(stderr).toContain("zita stopped the commit: the checks found 1 blocking problem.");
    expect(stderr).toMatch(/- BLD-1 · No type errors: TS2322 .*\(TypeScript [\d.]+, apps\/web\/tsconfig\.json\) \(apps\/web\/src\/cart\.ts:3\) → quality-check › Fixing, not passing/);
  });

  test("in a project the change did not touch is not read when nothing shared changed", () => {
    const root = zitaRepo(["BLD-1"], {}, { ...twoProjects, "apps/admin/src/panel.ts": "export const panel: number = 'one';\n" }, projects);

    // The web app's own change is fine; the admin app's old error is not part of it.
    write(root, "apps/web/src/cart.ts", 'import { total } from "../../../packages/shared/src/total";\n\nexport const sum: number = total([1, 2, 3]);\n');
    expect(zita(root, "check", "commit")).toMatchObject({ code: 0 });

    // A compiler config change reads every project.
    write(root, "apps/web/tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: "esnext", moduleResolution: "bundler", noUnusedLocals: true }, include: ["src"] }));
    const { code, stderr } = zita(root, "check", "commit");
    expect(code).toBe(1);
    expect(stderr).toContain("(apps/admin/src/panel.ts:1)");
  });

  test("caught at push, from a commit that skipped the commit check", () => {
    const root = zitaRepo(["BLD-1"], {}, twoProjects, projects);
    git(root, "switch", "-qc", "work");
    write(root, "apps/web/src/cart.ts", 'export const sum: number = "two";\n');
    git(root, "add", ".");
    git(root, "commit", "-qm", "skip", "--no-verify");

    const { code, stderr } = zita(root, "check", "push");
    expect(code).toBe(1);
    expect(stderr).toContain("(apps/web/src/cart.ts:1)");
  });
});

describe("a finding the agent disputed", () => {
  test("still stops the commit, with the dispute and its reason shown under it; a dispute of code no longer there is dropped", async () => {
    const root = zitaRepo(["DAT-6"], { "rules/casts.yml": castRule });
    const state = repoHome(root, env);
    // What the agent's dispute in a pi session left on the machine.
    await recordDispute(state, {
      source: "rule",
      check: "DAT-6",
      file: "src/user.ts",
      text: "input as User",
      title: "DAT-6 No blind casts",
      reason: "input is already parsed by the caller",
    });
    zita(root, "hooks", "install");

    // The line moved since the dispute: it still matches.
    const blocked = commit(root, { "src/user.ts": "// moved down\nexport const user = input as User;\n" });

    expect(blocked.code).not.toBe(0);
    expect(blocked.stderr).toContain("zita stopped the commit: the checks found 1 blocking problem.");
    expect(blocked.stderr).toContain(
      "(src/user.ts:2) → choose-the-right-state\n  disputed by the agent: “input is already parsed by the caller”. A dispute clears nothing: it still blocks until a person settles it.",
    );
    expect(readFileSync(join(state, DISPUTES_FILE), "utf8")).toContain("input is already parsed by the caller");

    // Fixed: the rule ran on the file and found nothing like it, so the dispute is dropped.
    expect(commit(root, { "src/user.ts": "export const user = parseUser(input);\n" }).code).toBe(0);
    expect(existsSync(join(state, DISPUTES_FILE)) ? readFileSync(join(state, DISPUTES_FILE), "utf8") : "").toBe("");
  });
});
