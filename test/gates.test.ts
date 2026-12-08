/**
 * Command seam: the rules, lint and type check run again at commit and push,
 * on code that never went through pi's tools. Real `git commit` and
 * `zita check` run the built zita on temporary repos.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { flaggedCode, subjectKey } from "../src/turn-end/findings.ts";
import { repoHome } from "../src/home.ts";
import { DISPUTES_FILE, recordDispute } from "../src/turn-end/disputes.ts";
import { FINDINGS_LOG } from "../src/turn-end/log.ts";
import { makeDir, typeScriptStack, write, writeRoles } from "./helpers.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");

/** git and zita run with no user or system git config, and zita's files in a throwaway folder. */
const home = makeDir("zita-home-");
const globalConfig = join(home, "gitconfig");
writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
const env = { ...process.env, ZITA_HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" };

function run(command: string, args: readonly string[], cwd: string, runEnv: NodeJS.ProcessEnv = env) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: runEnv });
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

/** A repo with zita on, only `checks` applied and blocking, `.zita/` files and `files` committed as the base. */
function zitaRepo(checks: readonly string[], zitaFiles: Record<string, string>, files: Record<string, string> = {}, projects?: unknown[]): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  // Marked blocking: these tests are about what stops git.
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(checks.map((id) => [id, { status: "applied", blocking: true }])) }));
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

/** The lines of one type in the checkout's findings log. */
const logged = (root: string, type: string) =>
  readFileSync(join(repoHome(root, env), FINDINGS_LOG), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line["type"] === type);
const loggedRuns = (root: string) => logged(root, "run");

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

  const ruff = spawnSync("sh", ["-c", "command -v ruff"], { encoding: "utf8" }).stdout.trim();
  test.skipIf(ruff === "")("a mapped ruff rule on a Python file stops the commit and the push", () => {
    const lint = { rules: { S113: { linter: "ruff", check: "PRD-1" } }, ruff: { command: ruff } };
    const root = zitaRepo(["PRD-1"], { "lint.json": JSON.stringify(lint) }, {}, [{ name: "app", root: ".", roles: { domain: { include: ["src/**"] } } }]);
    zita(root, "hooks", "install");
    const load = { "src/load.py": "import requests\n\n\ndef load(url):\n    return requests.get(url)\n" };
    const committed = commit(root, load);
    expect(committed.code).not.toBe(0);
    const finding = "- PRD-1 · Every call has a timeout: Probable use of `requests` call without timeout (lint S113: `requests.get`) (src/load.py:5) → outside-services";
    expect(committed.stderr).toContain(finding);

    git(root, "switch", "-qc", "work");
    git(root, "commit", "-qm", "skip the commit check", "--no-verify");
    const pushed = zita(root, "check", "push");
    expect(pushed.code).toBe(1);
    expect(pushed.stderr).toContain(finding);
  });

  test("with ruff not where lint.json says, a commit touching Python says the ruff rule did not run, and goes on", () => {
    const lint = { rules: { S113: { linter: "ruff", check: "PRD-1" } }, ruff: { command: ".venv/bin/ruff" } };
    const stack = { version: 1, projects: { app: { language: "python" } } };
    const root = zitaRepo(["PRD-1"], { "lint.json": JSON.stringify(lint), "stack.json": JSON.stringify(stack) }, {}, [{ name: "app", root: ".", roles: { domain: { include: ["src/**"] } } }]);
    write(root, "src/load.py", "import requests\n\n\ndef load(url):\n    return requests.get(url)\n");
    git(root, "add", ".");
    const { code, stdout, stderr } = zita(root, "check", "commit");
    expect(code).toBe(0);
    expect(stdout + stderr).toContain("zita: 1 check did not run at this commit:\n- PRD-1: lint S113: ruff not found at .venv/bin/ruff");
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
/**
 * The stack: each of the three projects is TypeScript, read with the
 * `tsconfig.json` at its root. With `manifests`, each lists the npm manifest
 * at its root; `lockfiles` are the repo's lockfile globs.
 */
const stackOf = (lists: { manifests?: boolean; lockfiles?: string[] } = {}) => ({
  "stack.json": JSON.stringify({
    version: 1,
    projects: Object.fromEntries(
      projects.map(({ name }) => [name, { language: "typescript", typeConfig: "tsconfig.json", ...(lists.manifests === true ? { manifests: [{ path: "package.json", format: "npm" }] } : {}) }]),
    ),
    ...(lists.lockfiles === undefined ? {} : { files: { lockfiles: lists.lockfiles } }),
  }),
});
const typed = stackOf({ manifests: true });

describe("a type error outside pi", () => {
  test("in a second project, caused by a change to a shared package, stops the commit", () => {
    const root = zitaRepo(["BLD-1"], typed, twoProjects, projects);
    zita(root, "hooks", "install");

    // Only the shared package changes; the error it causes is in the web app.
    const { code, stderr } = commit(root, {
      "packages/shared/src/total.ts": "export function total(items: number[]): string {\n  return items.join(\",\");\n}\n",
    });

    expect(code).not.toBe(0);
    expect(stderr).toContain("zita stopped the commit: the checks found 1 blocking problem.");
    expect(stderr).toMatch(/- BLD-1 · No type errors: TS2322 .*\(TypeScript [\d.]+, apps\/web\/tsconfig\.json\) \(apps\/web\/src\/cart\.ts:3\) → quality-check › Fixing, not passing/);
  });

  test("a package is shared only through the manifests the stack lists: with none listed, a change to it reads its own project alone", () => {
    const root = zitaRepo(["BLD-1"], stackOf(), twoProjects, projects);

    // The same change as above; no listed manifest says the web app depends on the package.
    write(root, "packages/shared/src/total.ts", "export function total(items: number[]): string {\n  return items.join(\",\");\n}\n");

    expect(zita(root, "check", "commit")).toMatchObject({ code: 0 });
  });

  test("a change to a lockfile the stack lists reads every project; a lockfile it does not list is a file like any other", () => {
    const files = { ...twoProjects, "apps/admin/src/panel.ts": "export const panel: number = 'one';\n", "deps/pins.lock": "one\n", "package-lock.json": "{}\n" };
    const root = zitaRepo(["BLD-1"], stackOf({ lockfiles: ["deps/*.lock"] }), files, projects);

    // No name is known to zita: this one is not on the list.
    write(root, "package-lock.json", '{ "lockfileVersion": 3 }\n');
    expect(zita(root, "check", "commit")).toMatchObject({ code: 0 });

    write(root, "deps/pins.lock", "two\n");
    const { code, stderr } = zita(root, "check", "commit");
    expect(code).toBe(1);
    expect(stderr).toContain("(apps/admin/src/panel.ts:1)");
  });

  test("in a project the change did not touch is not read when nothing shared changed", () => {
    const root = zitaRepo(["BLD-1"], typed, { ...twoProjects, "apps/admin/src/panel.ts": "export const panel: number = 'one';\n" }, projects);

    // The web app's own change is fine; the admin app's old error is not part of it.
    write(root, "apps/web/src/cart.ts", 'import { total } from "../../../packages/shared/src/total";\n\nexport const sum: number = total([1, 2, 3]);\n');
    expect(zita(root, "check", "commit")).toMatchObject({ code: 0 });

    // A compiler config change reads every project.
    write(root, "apps/web/tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: "esnext", moduleResolution: "bundler", noUnusedLocals: true }, include: ["src"] }));
    const { code, stderr } = zita(root, "check", "commit");
    expect(code).toBe(1);
    expect(stderr).toContain("(apps/admin/src/panel.ts:1)");
  });

  test("with no stack.json nothing is guessed from the tsconfig files: the commit goes on, and says the type check did not run and which setting is missing", () => {
    const root = zitaRepo(["BLD-1"], {}, twoProjects, projects);
    write(root, "apps/web/src/cart.ts", 'export const sum: number = "two";\n');
    git(root, "add", ".");

    const { code, stdout, stderr } = zita(root, "check", "commit");

    expect(code).toBe(0);
    expect(stdout + stderr).toContain(
      "zita: 1 check did not run at this commit:\n- BLD-1: type check: not set in .zita/stack.json: projects.shared.language, projects.web.language, projects.admin.language",
    );
  });

  test("a project's typeConfig can sit anywhere under any name: the error is found with it, and the tsconfig.json beside the code is not read", () => {
    const strict = { compilerOptions: { strict: true, noEmit: true }, include: ["../apps/admin/src"] };
    const loose = { "apps/admin/tsconfig.json": JSON.stringify({ compilerOptions: { strict: false, noEmit: true }, include: ["src"] }), "config/admin.json": JSON.stringify(strict) };
    const root = zitaRepo(["BLD-1"], { "stack.json": typeScriptStack({ admin: "../../config/admin.json" }) }, { ...twoProjects, ...loose }, projects);
    // An implicit any: an error under the named config only.
    write(root, "apps/admin/src/panel.ts", "export function twice(value) {\n  return value * 2;\n}\n");
    git(root, "add", ".");

    const { code, stderr } = zita(root, "check", "commit");

    expect(code).toBe(1);
    expect(stderr).toMatch(/- BLD-1 · No type errors: TS7006 .*\(TypeScript [\d.]+, config\/admin\.json\) \(apps\/admin\/src\/panel\.ts:1\)/);
  });

  test("a change to a config the stack names, whatever its name, reads every project; a named config that is gone stops the commit, saying so", () => {
    const strict = { compilerOptions: { strict: true, noEmit: true }, include: ["../apps/admin/src"] };
    const stack = { "stack.json": typeScriptStack({ web: "tsconfig.json", admin: "../../config/admin.json" }) };
    // The admin app's error is old: a change to the web app alone does not read it.
    const root = zitaRepo(["BLD-1"], stack, { ...twoProjects, "config/admin.json": JSON.stringify(strict), "apps/admin/src/panel.ts": "export const panel: number = 'one';\n" }, projects);
    write(root, "apps/web/src/cart.ts", 'import { total } from "../../../packages/shared/src/total";\n\nexport const sum: number = total([1, 2, 3]);\n');
    expect(zita(root, "check", "commit")).toMatchObject({ code: 0 });

    write(root, "config/admin.json", JSON.stringify({ ...strict, compilerOptions: { ...strict.compilerOptions, noUnusedLocals: true } }));
    const changed = zita(root, "check", "commit");
    expect(changed.code).toBe(1);
    expect(changed.stderr).toContain("(apps/admin/src/panel.ts:1)");

    rmSync(join(root, "config/admin.json"));
    const gone = zita(root, "check", "commit");
    expect(gone.code).toBe(1);
    expect(gone.stderr).toContain("the check itself failed, so it did not run: config/admin.json cannot be read: fix typeConfig in .zita/stack.json");
  });

  test("caught at push, from a commit that skipped the commit check", () => {
    const root = zitaRepo(["BLD-1"], typed, twoProjects, projects);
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
  /** What the agent's dispute in a pi session left on the machine. */
  const disputeCast = (state: string) =>
    recordDispute(state, {
      source: "rule",
      check: "DAT-6",
      file: "src/user.ts",
      subjectHash: subjectKey(flaggedCode("input as User")),
      text: "input as User",
      title: "DAT-6 No blind casts",
      reason: "input is already parsed by the caller",
    });
  /** A person, in a terminal outside pi. */
  const outside: NodeJS.ProcessEnv = { ...env, PI_CODING_AGENT: undefined };
  const person = (cwd: string, ...args: string[]) => run(process.execPath, [CLI, ...args], cwd, outside);
  const idOf = (root: string) => (JSON.parse(person(root, "disputes", "--json").stdout) as { id: string }[])[0]!.id;

  test("open, it is a note at commit and stops the push", async () => {
    const root = zitaRepo(["DAT-6"], { "rules/casts.yml": castRule });
    git(root, "switch", "-qc", "work");
    await disputeCast(repoHome(root, env));
    zita(root, "hooks", "install");

    // The line moved since the dispute: it still matches.
    const committed = commit(root, { "src/user.ts": "// moved down\nexport const user = input as User;\n" });
    expect(committed.code).toBe(0);
    // git shows a hook's output on stderr.
    expect(committed.stderr).toContain("zita: the commit checks passed, with 1 note:");
    expect(committed.stderr).toMatch(
      /\(src\/user\.ts:2\) → choose-the-right-state \[[0-9a-f]{8}\]\n {2}disputed by the agent \(dispute [0-9a-f]{8}\): “input is already parsed by the caller”\. Open until a person settles it/,
    );

    const pushed = zita(root, "check", "push");
    expect(pushed.code).toBe(1);
    expect(pushed.stderr).toContain("zita stopped the push: the checks found 1 blocking problem.");
    expect(pushed.stderr).toContain("disputed by the agent");
  });

  test("blocks the push until a person waives it; then it is a note, and the waiver is listed and logged", async () => {
    const root = zitaRepo(["DAT-6"], { "rules/casts.yml": castRule });
    git(root, "switch", "-qc", "work");
    const state = repoHome(root, env);
    await disputeCast(state);
    write(root, "src/user.ts", "export const user = input as User;\n");
    expect(zita(root, "check", "push").code).toBe(1);

    const id = idOf(root);
    // The agent's shell cannot settle it.
    const refused = run(process.execPath, [CLI, "disputes", "waive", id, "fine"], root, { ...env, PI_CODING_AGENT: "true" });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("Refused: only a person settles a dispute");
    expect(zita(root, "check", "push").code).toBe(1);

    const waived = person(root, "disputes", "waive", id, "the", "caller", "parses", "it");
    expect(waived).toMatchObject({ code: 0, stdout: `Dispute ${id} (DAT-6, src/user.ts) is waived. Its finding is a note everywhere.\n` });
    const pushed = zita(root, "check", "push");
    expect(pushed.code).toBe(0);
    expect(pushed.stdout).toContain("zita: the push checks passed, with 1 note:");
    expect(pushed.stdout).toContain("Waived by the person on");

    const listed = person(root, "disputes");
    expect(listed.stdout).toContain("Disputes in this checkout: 0 open, 0 upheld, 1 waived.");
    expect(listed.stdout).toContain(`${id}  WAIVED  DAT-6 No blind casts (src/user.ts)`);
    expect(listed.stdout).toContain("waived by the person");
    expect(JSON.parse(person(root, "disputes", "--json").stdout)).toEqual([
      expect.objectContaining({ id, state: "waived", check: "DAT-6", file: "src/user.ts", reason: "input is already parsed by the caller", settledBy: "person", settledReason: "the caller parses it" }),
    ]);
    // The summary counts it per check.
    expect(person(root, "findings").stdout).toMatch(/ +1 +0 +DAT-6 No blind casts/);
    expect(logged(root, "settlement")).toEqual([expect.objectContaining({ id, check: "DAT-6", state: "waived", settledBy: "person", reason: "the caller parses it" })]);
  });

  test("upheld, it stops the commit; an unknown ID or no reason is refused", async () => {
    const root = zitaRepo(["DAT-6"], { "rules/casts.yml": castRule });
    await disputeCast(repoHome(root, env));
    write(root, "src/user.ts", "export const user = input as User;\n");
    expect(zita(root, "check", "commit").code).toBe(0);

    expect(person(root, "disputes", "uphold", "nope", "why")).toMatchObject({ code: 1, stderr: expect.stringContaining("No dispute nope stands in this checkout.") });
    expect(person(root, "disputes", "uphold", idOf(root)).code).toBe(2);
    expect(person(root, "disputes", "uphold", idOf(root), "parse at the edge").code).toBe(0);
    const blocked = zita(root, "check", "commit");
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain("Upheld by the person on");
  });

  test("a dispute of code no longer there is dropped", async () => {
    const root = zitaRepo(["DAT-6"], { "rules/casts.yml": castRule });
    const state = repoHome(root, env);
    await disputeCast(state);
    write(root, "src/user.ts", "export const user = input as User;\n");
    expect(zita(root, "check", "commit").code).toBe(0);
    expect(readFileSync(join(state, DISPUTES_FILE), "utf8")).toContain("input is already parsed by the caller");

    // Fixed: the rule ran on the file and found nothing like it, so the dispute is dropped.
    write(root, "src/user.ts", "export const user = parseUser(input);\n");
    expect(zita(root, "check", "commit").code).toBe(0);
    expect(existsSync(join(state, DISPUTES_FILE)) ? readFileSync(join(state, DISPUTES_FILE), "utf8") : "").toBe("");
  });
});
