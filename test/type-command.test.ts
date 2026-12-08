/**
 * BLD-1 in a project whose type checker is the repo's own program, named in
 * `.zita/stack.json` (`types.checker`, `types.command`).
 *
 * - The stack reader: what the two keys accept.
 * - Check seam: one project's command run on a fake repo, with canned mypy
 *   output in place of the program.
 * - Command seam: the built `zita check`, `zita baseline` and `zita stack` on
 *   temporary repos, with a script that writes what mypy writes; and with the
 *   machine's own mypy on a small Python project, skipped when it has none.
 * - Session seam: `/zita status`.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Baseline } from "../src/baseline.ts";
import { describeEvidence, gatherEvidence } from "../src/check-evidence.ts";
import { CHECKS } from "../src/checks.ts";
import zitaExtension from "../src/index.ts";
import { checkTools } from "../src/machine.ts";
import { readRoleMap } from "../src/roles.ts";
import { parseStack, readStack } from "../src/stack.ts";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../src/thresholds.ts";
import type { ToolRun } from "../src/tools.ts";
import { checkChange } from "../src/turn-end/check-change.ts";
import { flaggedCode, subjectKey } from "../src/turn-end/findings.ts";
import { locateTypeCommands, namedTypeCommands, runTypeCommand, typeCheckReach, typeCommandsSkipped, type LocatedTypeCommand } from "../src/type-command.ts";
import { loadExtension, makeContext, makeDir, write, writeZitaHooks } from "./helpers.ts";
import { fakeRepo, mapOf } from "./turn-end/fake-repo.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");

/** A person in a terminal outside pi: no `PI_CODING_AGENT`, no user or system git config, and zita's files in a throwaway folder. */
const home = makeDir("zita-home-");
const globalConfig = write(home, "gitconfig", "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
const env: NodeJS.ProcessEnv = { ...process.env, ZITA_HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1", PI_CODING_AGENT: undefined };

function run(command: string, args: readonly string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}
const git = (cwd: string, ...args: string[]) => run("git", args, cwd);
const zita = (cwd: string, ...args: string[]) => run(process.execPath, [CLI, ...args], cwd);

/** Two projects: `web`, in TypeScript, and `api`, in Python. */
const PROJECTS = [
  { name: "web", root: "web", roles: { domain: { include: ["src/**/*.ts"] } } },
  { name: "api", root: "api", roles: { domain: { include: ["app/**/*.py"] } } },
];
const roles = mapOf(PROJECTS);

const MYPY = ["bin/mypy", "-O", "json", "{files}"];
/** That command as the stack reader gives it, and the project it is for. */
const COMMAND = { checker: "mypy", program: "bin/mypy", args: ["-O", "json", "{files}"] } as const;
const API = { name: "api", root: "api", language: "python" } as const;
const stackOf = (api: unknown, web: unknown = {}) => parseStack(JSON.stringify({ version: 1, projects: { web, api } }), roles);

describe("types.checker and types.command in stack.json", () => {
  test("a Python project names mypy and the command that runs it, from its root", () => {
    const stack = stackOf({ language: "python", types: { checker: "mypy", command: MYPY } });
    expect(stack.flags).toEqual([]);
    expect(stack.projects.get("api")?.typeCommand).toEqual(COMMAND);
    expect(namedTypeCommands(stack, roles)).toEqual([{ kind: "named", project: API, command: COMMAND }]);
  });

  test("a Python project with no types has the type check off there, and the reason names the setting", () => {
    const stack = stackOf({ language: "python" });
    expect(stack.flags).toEqual([]);
    expect(namedTypeCommands(stack, roles)).toEqual([{ kind: "not set", project: API, setting: "projects.api.types" }]);
    // Nothing at all is read: every setting to write is named, in the role map's order.
    expect(typeCheckReach(stack, roles)).toEqual({ off: "not set in .zita/stack.json: projects.web.language, projects.api.types" });
  });

  test("a TypeScript project needs no checker: a stack written before the key reads as it did, and `typescript` says the same", () => {
    const before = stackOf({ language: "python" }, { language: "typescript", typeConfig: "tsconfig.json", types: { compiler: "node_modules/typescript" } });
    const named = stackOf({ language: "python" }, { language: "typescript", typeConfig: "tsconfig.json", types: { checker: "typescript", compiler: "node_modules/typescript" } });
    expect(before.flags).toEqual([]);
    expect(named.flags).toEqual([]);
    expect(named.projects.get("web")).toEqual(before.projects.get("web"));
    // The type check reads the TypeScript project, and is off in the Python one.
    expect(typeCheckReach(named, roles)).toEqual({ off: null, skips: ["api: not set in .zita/stack.json: projects.api.types"] });
  });

  test("a checker in the wrong language, one zita does not read, a checker without its command and a command without its checker are flagged and ignored", () => {
    const flagsOf = (api: unknown, web: unknown = {}) => stackOf(api, web).flags;
    expect(flagsOf({ language: "python", types: { checker: "typescript" } })).toEqual(["projects.api.types.checker: typescript is read only when language is typescript"]);
    expect(flagsOf({}, { language: "typescript", types: { checker: "mypy", command: MYPY } })).toEqual(["projects.web.types.checker: mypy is read only when language is python"]);
    expect(flagsOf({ types: { checker: "mypy", command: MYPY } })).toEqual(["projects.api.types.checker: mypy is read only when language is python"]);
    expect(flagsOf({ language: "python", types: { checker: "pyright", command: ["pyright"] } })).toEqual(["projects.api.types.checker: must be typescript or mypy"]);
    expect(flagsOf({ language: "python", types: { checker: "mypy" } })).toEqual(["projects.api.types.checker: mypy needs types.command, the command that runs it"]);
    expect(flagsOf({ language: "python", types: { command: MYPY } })).toEqual(["projects.api.types.command: read only with types.checker, which names the checker it runs"]);
    expect(flagsOf({}, { language: "typescript", types: { checker: "typescript", command: ["tsc"] } })).toEqual([
      "projects.web.types.command: read only with a checker the repo runs; typescript runs in zita's process",
    ]);
    for (const api of [{ language: "python", types: { checker: "typescript" } }, { language: "python", types: { checker: "mypy" } }, { language: "python", types: { command: MYPY } }])
      expect(stackOf(api).projects.get("api")?.typeCommand).toBeNull();
  });

  test("types is read once: a key zita does not know beside the checker and its command, and none of it is read", () => {
    const stack = stackOf({ language: "python", types: { checker: "mypy", command: MYPY, cache: ".mypy_cache" } });
    expect(stack.flags).toEqual(['projects.api.types: types: Unrecognized key: "cache"']);
    expect(stack.projects.get("api")?.typeCommand).toBeNull();
  });

  test("the command is a list, its program takes no placeholder, and {files} is a whole argument", () => {
    const flagsOf = (command: unknown) => stackOf({ language: "python", types: { checker: "mypy", command } }).flags;
    expect(flagsOf("bin/mypy -O json {files}")).toEqual(["projects.api.types.command: must be a list: the program, then its arguments"]);
    expect(flagsOf([])).toEqual(["projects.api.types.command: must be a list: the program, then its arguments"]);
    expect(flagsOf(["bin/mypy", 5])).toEqual(["projects.api.types.command: must be a list: the program, then its arguments"]);
    expect(flagsOf(["{files}"])).toEqual(["projects.api.types.command: the program, the first item, takes no placeholder"]);
    expect(flagsOf(["bin/mypy", "--files={files}"])).toEqual(["projects.api.types.command: {files} must be a whole argument: it stands for several files"]);
    // The whole project, with no placeholder, is a command too.
    expect(flagsOf(["bin/mypy", "-O", "json", "."])).toEqual([]);
  });
});

/** What mypy 2.3.1 printed with `-O json` for two files, a note and a plugin's warning among its errors. */
const CANNED = [
  "warning: The `fitz` API is deprecated and will be removed in future. Use `import pymupdf` instead.",
  '{"file": "app/a.py", "line": 5, "column": 9, "end_line": 5, "end_column": 15, "message": "Incompatible types in assignment (expression has type \\"str\\", variable has type \\"int\\")", "hint": null, "code": "assignment", "severity": "error"}',
  '{"file": "app/a.py", "line": 6, "column": 4, "end_line": 6, "end_column": 7, "message": "Argument 1 to \\"add\\" has incompatible type \\"str\\"; expected \\"int\\"", "hint": null, "code": "arg-type", "severity": "error"}',
  '{"file": "app/a.py", "line": 7, "column": 12, "end_line": 7, "end_column": 13, "message": "Revealed type is \\"int\\"", "hint": null, "code": "misc", "severity": "note"}',
  '{"file": "app/b.py", "line": 3, "column": 9, "end_line": 3, "end_column": 18, "message": "Incompatible types in assignment (expression has type \\"int\\", variable has type \\"str\\")", "hint": null, "code": "assignment", "severity": "error"}',
  '{"file": "../../outside/c.py", "line": 1, "column": 0, "message": "Outside the folder holding .zita/", "hint": null, "code": null, "severity": "error"}',
  "",
].join("\n");

describe("one project's type command, on canned mypy output", () => {
  type Ready = Extract<LocatedTypeCommand, { kind: "ready" }>;
  const ready: Ready = { kind: "ready", project: API, command: COMMAND, path: "/repo/api/bin/mypy" };
  const WHOLE = { ...COMMAND, args: ["-O", "json", "."] };
  const A = 'def add(a: int, b: int) -> int:\n    return a + b\n\n\nx: int = "nope"\nadd("a", 1)\nreveal_type(x)\n';
  const B = "from app.a import add\n\n    y: str = add(1, 2)\n";
  const head = { "api/app/a.py": A, "api/app/b.py": B, "api/app/gone.txt": "notes\n" };

  /** Runs the command with `printed` in place of the program, and keeps what it was run with. */
  async function check(repo: ReturnType<typeof fakeRepo>, printed: Partial<ToolRun> = {}, command: Ready = ready, thresholds: Thresholds = DEFAULT_THRESHOLDS) {
    const calls: { file: string; args: readonly string[]; cwd: string }[] = [];
    const exec = (file: string, args: readonly string[], cwd: string) => {
      calls.push({ file, args, cwd });
      return Promise.resolve({ status: 1, stdout: CANNED, stderr: "", ...printed });
    };
    return { found: await runTypeCommand(command, repo, roles, thresholds, exec), calls };
  }

  test("a run past its time limit was stopped and did not run: the reason names the command, its project, the limit and the threshold to raise", async () => {
    const limits = { ...DEFAULT_THRESHOLDS, "type-command-seconds-max": 90 };
    const given: number[] = [];
    const clean = (_file: string, _args: readonly string[], _cwd: string, timeoutMs: number) => {
      given.push(timeoutMs);
      return Promise.resolve({ status: 0, stdout: "", stderr: "" });
    };
    await runTypeCommand(ready, fakeRepo({ head }), roles, limits, clean);
    expect(given).toEqual([90_000]);

    await expect(check(fakeRepo({ head }), { status: null, stdout: "", timedOut: true }, ready, limits)).rejects.toThrow(
      "the type command of api (mypy), run as bin/mypy -O json {files}, ran past its time limit of 1 min 30 s, and it and what it started were stopped. If it needs longer, raise type-command-seconds-max in .zita/thresholds.json",
    );
  });

  test("each error is placed by its file from the base and its line, with the line's text; notes, other lines and files outside the base are left out", async () => {
    const { found, calls } = await check(fakeRepo({ head }));

    expect(found).toEqual([
      {
        file: "api/app/a.py",
        errors: [
          { line: 5, code: "assignment", message: 'Incompatible types in assignment (expression has type "str", variable has type "int")', quote: 'x: int = "nope"' },
          { line: 6, code: "arg-type", message: 'Argument 1 to "add" has incompatible type "str"; expected "int"', quote: 'add("a", 1)' },
        ],
      },
      // The flagged line, trimmed: a reindent keeps the finding's identity.
      { file: "api/app/b.py", errors: [{ line: 3, code: "assignment", message: 'Incompatible types in assignment (expression has type "int", variable has type "str")', quote: "y: str = add(1, 2)" }] },
    ]);
    // Run from the project's root, with the changed Python files from that root in place of {files}.
    expect(calls).toEqual([{ file: "/repo/api/bin/mypy", args: ["-O", "json", "app/a.py", "app/b.py"], cwd: "/repo/api" }]);
  });

  test("{files} is the changed Python files of the project that still exist, stubs included; with none, nothing runs", async () => {
    const base = { ...head, "api/app/old.py": "x = 1\n", "web/src/cart.ts": "export const cart = 1;\n" };
    const changed = { ...head, "api/app/a.py": `${A}z = 1\n`, "api/app/a.pyi": "z: int\n", "api/app/gone.txt": "more notes\n", "web/src/cart.ts": "export const cart = 2;\n", "web/src/tool.py": "x = 1\n" };

    // A deleted file, a file that is not Python and another project's files are not passed.
    expect((await check(fakeRepo({ base, head: changed }))).calls.map((call) => call.args)).toEqual([["-O", "json", "app/a.py", "app/a.pyi"]]);
    // Only a text file and a deleted file changed: no Python file to check.
    const none = await check(fakeRepo({ base, head: { ...head, "api/app/gone.txt": "more notes\n", "web/src/cart.ts": "export const cart = 1;\n" } }));
    expect(none).toEqual({ found: null, calls: [] });
  });

  test("without {files}, the command runs as written whenever the change touches the project, a deleted file included", async () => {
    const whole = { ...ready, command: WHOLE };
    const base = { ...head, "api/app/old.py": "x = 1\n" };

    expect((await check(fakeRepo({ base, head }), {}, whole)).calls.map((call) => call.args)).toEqual([["-O", "json", "."]]);
    expect(await check(fakeRepo({ base: head, head: { ...head, "web/src/cart.ts": "export const cart = 2;\n" } }), {}, whole)).toEqual({ found: null, calls: [] });
  });

  test("a syntax error stops mypy with status 2, and is still an error it reports", async () => {
    const printed = '{"file": "app/a.py", "line": 1, "column": 12, "message": "Invalid syntax", "hint": null, "code": "syntax", "severity": "error"}\n';
    const { found } = await check(fakeRepo({ head: { "api/app/a.py": "def broken(:\n" } }), { status: 2, stdout: printed });
    expect(found).toEqual([{ file: "api/app/a.py", errors: [{ line: 1, code: "syntax", message: "Invalid syntax", quote: "def broken(:" }] }]);
  });

  test("an error about the whole file has no line: it is placed in the file alone, and its message stands for the flagged code", async () => {
    const printed = '{"file": "app/a.py", "line": -1, "column": -1, "message": "Source file found twice under different module names", "hint": null, "code": null, "severity": "error"}\n';
    const { found } = await check(fakeRepo({ head }), { status: 2, stdout: printed });
    expect(found).toEqual([{ file: "api/app/a.py", errors: [{ line: null, code: null, message: "Source file found twice under different module names", quote: "Source file found twice under different module names" }] }]);
  });

  test("where the type check is off, a change that would have run the command there says so: a project with no command on a changed Python file, a missing program as its command would have run", () => {
    const unset: LocatedTypeCommand = { kind: "not set", project: API, setting: "projects.api.types" };
    const missing: LocatedTypeCommand = { kind: "missing", project: API, command: WHOLE, reason: "its program is not found" };
    const python = fakeRepo({ base: head, head: { ...head, "api/app/a.py": `${A}z = 1\n` } });
    const notes = fakeRepo({ base: head, head: { ...head, "api/app/gone.txt": "more notes\n" } });
    const elsewhere = fakeRepo({ base: head, head: { ...head, "web/src/cart.ts": "export const cart = 2;\n" } });

    expect(typeCommandsSkipped([unset], python, roles)).toEqual(["not set in .zita/stack.json: projects.api.types (run the stack stage of /zita align-harness)"]);
    expect(typeCommandsSkipped([unset], notes, roles)).toEqual([]);
    // A command that checks the whole project would have run on any change under its root.
    expect(typeCommandsSkipped([missing], notes, roles)).toEqual(["its program is not found"]);
    expect(typeCommandsSkipped([{ ...missing, command: COMMAND }], notes, roles)).toEqual([]);
    expect(typeCommandsSkipped([unset, missing, ready], elsewhere, roles)).toEqual([]);
  });

  test("a clean run reports nothing; nor does a run of notes alone, which mypy ends with status 1", async () => {
    expect((await check(fakeRepo({ head }), { status: 0, stdout: "" })).found).toEqual([]);
    const note = '{"file": "app/a.py", "line": 2, "column": 4, "message": "By default the bodies of untyped functions are not checked, consider using --check-untyped-defs", "hint": null, "code": "annotation-unchecked", "severity": "note"}\n';
    expect((await check(fakeRepo({ head }), { status: 1, stdout: note })).found).toEqual([]);
  });

  test("a command that fails and prints no report zita reads did not run: it says what was printed and what the command must do", async () => {
    const usage = "usage: mypy [-h] [-v] [-V] [more options; see below]\nmypy: error: unrecognized arguments: --bogus\n";
    await expect(check(fakeRepo({ head }), { status: 2, stdout: "", stderr: usage })).rejects.toThrow(
      "the type command of api (mypy) failed (status 2) and printed no report zita reads: usage: mypy [-h] [-v] [-V] [more options; see below]\nmypy: error: unrecognized arguments: --bogus. the command must make mypy print its errors as JSON (-O json); fix types.command in .zita/stack.json",
    );
    // Errors printed as text, without -O json: none is read, so nothing is passed off as clean.
    await expect(check(fakeRepo({ head }), { status: 1, stdout: 'app/a.py:5: error: Incompatible types in assignment  [assignment]\nFound 1 error in 1 file (checked 1 source file)\n' })).rejects.toThrow(
      /failed \(status 1\) and printed no report zita reads: app\/a\.py:5: error: Incompatible types/,
    );
    // Killed part way: what it printed until then is not the whole report, so no error in it is passed off as all there is.
    await expect(check(fakeRepo({ head }), { status: null })).rejects.toThrow("the type command of api (mypy) failed (killed) and printed no report zita reads");
    // A failure that stops mypy says why in an error; with notes alone, it stopped for a reason zita did not read.
    const note = '{"file": "app/a.py", "line": 2, "column": 4, "message": "a note", "hint": null, "code": "misc", "severity": "note"}\n';
    await expect(check(fakeRepo({ head }), { status: 2, stdout: note, stderr: "INTERNAL ERROR" })).rejects.toThrow("failed (status 2) and printed no report zita reads: INTERNAL ERROR");
    await expect(check(fakeRepo({ head }), { status: null, stdout: "", stderr: "", error: "spawn EACCES" })).rejects.toThrow("the type command of api (mypy) could not start (spawn EACCES)");
    await expect(check(fakeRepo({ head }), { status: null, stdout: "", stderr: "", error: "spawn E2BIG" })).rejects.toThrow(
      "could not start (spawn E2BIG): the list of files is too long for one command. Leave {files} out, so the command checks the project as it names it",
    );
  });
});

/**
 * A script that writes what `mypy -O json` writes: an error on each line that
 * assigns a string to an `int`, with a note under it and a plugin's warning
 * above. It reads the files it is given, or every `.py` file under the folder
 * it runs in. A line that says `# found twice` gets an error about the whole
 * file. `--version` prints mypy's version line; `--crash` fails as mypy does
 * on an argument it does not know.
 */
const FAKE = write(
  makeDir("fake-mypy-"),
  "mypy.mjs",
  `import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("mypy 9.9.9 (compiled: no)");
  process.exit(0);
}
if (args.includes("--crash")) {
  console.error("mypy: error: unrecognized arguments: --crash");
  process.exit(2);
}
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.name.startsWith(".") ? [] : entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith(".py") ? [join(dir, entry.name)] : []));
const named = args.filter((arg) => arg.endsWith(".py"));
const files = args.includes(".") ? walk(".") : named;
let errors = 0;
console.log("warning: a plugin wrote this line");
for (const file of files)
  readFileSync(file, "utf8").split("\\n").forEach((text, index) => {
    if (text.includes("# found twice")) {
      errors += 1;
      console.log(JSON.stringify({ file, line: -1, column: -1, message: "Source file found twice under different module names", hint: null, code: null, severity: "error" }));
    }
    if (!/: int = "/.test(text)) return;
    errors += 1;
    const message = 'Incompatible types in assignment (expression has type "str", variable has type "int")';
    console.log(JSON.stringify({ file, line: index + 1, column: 0, message, hint: null, code: "assignment", severity: "error" }));
    console.log(JSON.stringify({ file, line: index + 1, column: 0, message: "See the docs", hint: null, code: "assignment", severity: "note" }));
  });
process.exit(errors > 0 ? 1 : 0);
`,
);
/** The stand-in as a type command: node runs it, on the changed files or, with `.`, on the project. */
const fakeMypy = (...args: string[]) => [process.execPath, FAKE, "-O", "json", ...args];
const pythonStack = (types: unknown) => JSON.stringify({ version: 1, projects: { api: { language: "python", ...(types === null ? {} : { types }) } } });
const CLOCK = "def tick() -> int:\n    return 1\n";
const BROKEN = 'def tick() -> int:\n    return 1\n\n\nlimit: int = "ten"\n';
const ASSIGNMENT = 'Incompatible types in assignment (expression has type "str", variable has type "int") [assignment]';

/** A repo with zita on, BLD-1 applied and blocking, the two projects, and `api/app/clock.py` committed as the base. */
function zitaRepo(stack: string | null, files: Record<string, string> = {}): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  // Every other ID has a status too, so /zita status flags nothing of the manifest.
  const statuses = CHECKS.map((check) => [check.id, check.id === "BLD-1" ? { status: "applied", blocking: true } : { status: "not-applicable", reason: "not what these tests are about" }]);
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(statuses) }));
  write(root, ".zita/roles.json", JSON.stringify({ projects: PROJECTS }));
  if (stack !== null) write(root, ".zita/stack.json", stack);
  for (const [path, content] of Object.entries({ "api/app/clock.py": CLOCK, ...files })) write(root, path, content);
  git(root, "add", ".");
  expect(git(root, "commit", "-qm", "start", "--no-verify").code).toBe(0);
  return root;
}

describe("a type error in a project a command checks", () => {
  test("stops the turn end, the commit and the push, with the same card as a TypeScript error", async () => {
    const root = zitaRepo(pythonStack({ checker: "mypy", command: fakeMypy("{files}") }));
    write(root, "api/app/clock.py", BROKEN);
    const card = `BLD-1 · No type errors: ${ASSIGNMENT} (mypy, api) (api/app/clock.py:5) → quality-check › Fixing, not passing`;

    const turnEnd = await checkChange(root, join(root, ".zita"), "turn-end", { stateDir: makeDir("zita-state-") });
    expect(turnEnd!.run.ran).toEqual(["BLD-1"]);
    expect(turnEnd!.run.findings).toEqual([
      expect.objectContaining({ check: "BLD-1", blocking: true, source: "types", by: "type check", file: "api/app/clock.py", line: 5, subject: flaggedCode('limit: int = "ten"'), fix: "quality-check › Fixing, not passing" }),
    ]);

    const commit = zita(root, "check", "commit");
    expect(commit.code).toBe(1);
    expect(commit.stderr).toContain(`- ${card}`);
    // The note under the error and the plugin's warning are not findings.
    expect(commit.stderr).toContain("the checks found 1 blocking problem");

    git(root, "switch", "-qc", "work");
    git(root, "add", ".");
    git(root, "commit", "-qm", "skip", "--no-verify");
    const push = zita(root, "check", "push");
    expect(push.code).toBe(1);
    expect(push.stderr).toContain(`- ${card}`);
  });

  test("with {files}, only the changed files are checked; without it, the command runs on the project, and an old error in a file the change left alone is found", () => {
    const old = { "api/app/old.py": 'size: int = "big"\n' };
    const files = zitaRepo(pythonStack({ checker: "mypy", command: fakeMypy("{files}") }), old);
    write(files, "api/app/clock.py", `${CLOCK}\n\ndef tock() -> int:\n    return 2\n`);
    expect(zita(files, "check", "commit")).toMatchObject({ code: 0 });

    const whole = zitaRepo(pythonStack({ checker: "mypy", command: fakeMypy(".") }), old);
    write(whole, "api/app/clock.py", `${CLOCK}\n\ndef tock() -> int:\n    return 2\n`);
    const { code, stderr } = zita(whole, "check", "commit");
    expect(code).toBe(1);
    expect(stderr).toContain(`- BLD-1 · No type errors: ${ASSIGNMENT} (mypy, api) (api/app/old.py:1)`);
    // A change outside the project runs nothing.
    git(whole, "checkout", "-q", "--", ".");
    write(whole, "web/src/cart.ts", "export const cart = 1;\n");
    expect(zita(whole, "check", "commit")).toMatchObject({ code: 0 });
  });

  test("an error about the whole file is a finding on the file, with no line and no code", () => {
    const root = zitaRepo(pythonStack({ checker: "mypy", command: fakeMypy("{files}") }));
    write(root, "api/app/clock.py", `${CLOCK}# found twice\n`);

    const { code, stderr } = zita(root, "check", "commit");

    expect(code).toBe(1);
    expect(stderr).toContain("- BLD-1 · No type errors: Source file found twice under different module names (mypy, api) (api/app/clock.py) → quality-check › Fixing, not passing");
  });

  test("at most ten per file, those on changed lines first", () => {
    const eleven = Array.from({ length: 11 }, (_, index) => `old${String(index)}: int = "x"`).join("\n");
    const root = zitaRepo(pythonStack({ checker: "mypy", command: fakeMypy("{files}") }), { "api/app/many.py": `${eleven}\n` });
    write(root, "api/app/many.py", `${eleven}\nnew: int = "y"\n`);

    const { stderr } = zita(root, "check", "commit");

    expect(stderr).toContain("the checks found 10 blocking problems");
    expect(stderr).toContain("(api/app/many.py:12)");
    expect(stderr).not.toContain("(api/app/many.py:11)");
  });

  test("a Python project with no types: the commit goes on, and says the type check did not run there and which setting is missing", () => {
    const root = zitaRepo(pythonStack(null));
    write(root, "api/app/clock.py", BROKEN);

    const { code, stdout, stderr } = zita(root, "check", "commit");

    expect(code).toBe(0);
    expect(stdout + stderr).toContain(
      "zita: 1 check did not run at this commit:\n- BLD-1: type check: not set in .zita/stack.json: projects.api.types (run the stack stage of /zita align-harness)",
    );
    // A change that touches no Python file there says nothing.
    git(root, "checkout", "-q", "--", ".");
    write(root, "api/notes.txt", "notes\n");
    const other = zita(root, "check", "commit");
    expect(other.stdout + other.stderr).not.toContain("BLD-1");
  });

  test("a command whose program is not on this machine: the type check is off there, the commit says so and goes on; a mypy on PATH is not run in its place", () => {
    const root = zitaRepo(pythonStack({ checker: "mypy", command: [".venv/bin/mypy", "-O", "json", "{files}"] }));
    write(root, "api/app/clock.py", BROKEN);
    // A mypy that would report the error, first on PATH: the stack names another program, so it is not looked for.
    const onPath = makeDir("path-");
    chmodSync(write(onPath, "mypy", `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`), 0o755);

    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, "check", "commit"], { cwd: root, encoding: "utf8", env: { ...env, PATH: `${onPath}:${process.env["PATH"] ?? ""}` } });

    expect(status).toBe(0);
    expect(stdout + stderr).toContain(
      `- BLD-1: type check: the type command of api: its program .venv/bin/mypy is not found at ${join(root, "api/.venv/bin/mypy")}. Install it, or fix it in .zita/stack.json`,
    );
    expect(stdout + stderr).not.toContain("Incompatible types");
  });

  test("a Python project with no types runs no mypy, though one is on PATH", () => {
    const root = zitaRepo(pythonStack(null));
    write(root, "api/app/clock.py", BROKEN);
    const onPath = makeDir("path-");
    chmodSync(write(onPath, "mypy", `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`), 0o755);

    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, "check", "commit"], { cwd: root, encoding: "utf8", env: { ...env, PATH: `${onPath}:${process.env["PATH"] ?? ""}` } });

    expect(status).toBe(0);
    expect(stdout + stderr).not.toContain("Incompatible types");
  });

  test("a command that fails and prints no report zita reads is a blocking finding that says it did not run", () => {
    const root = zitaRepo(pythonStack({ checker: "mypy", command: fakeMypy("--crash", "{files}") }));
    write(root, "api/app/clock.py", `${CLOCK}\n`);

    const { code, stderr } = zita(root, "check", "commit");

    expect(code).toBe(1);
    expect(stderr).toContain(
      "- BLD-1 · the check itself failed, so it did not run: the type command of api (mypy) failed (status 2) and printed no report zita reads: mypy: error: unrecognized arguments: --crash. the command must make mypy print its errors as JSON (-O json); fix types.command in .zita/stack.json",
    );
  });

  test("a TypeScript project is still checked in zita's process beside it, and each says its own checker", () => {
    const stack = JSON.stringify({
      version: 1,
      projects: { web: { language: "typescript", typeConfig: "tsconfig.json", types: { checker: "typescript" } }, api: { language: "python", types: { checker: "mypy", command: fakeMypy("{files}") } } },
    });
    const root = zitaRepo(stack, { "web/tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }), "web/src/cart.ts": "export const cart = 1;\n" });
    write(root, "web/src/cart.ts", 'export const cart: number = "one";\n');
    write(root, "api/app/clock.py", BROKEN);

    const { code, stderr } = zita(root, "check", "commit");

    expect(code).toBe(1);
    expect(stderr).toMatch(/- BLD-1 · No type errors: TS2322 .*\(TypeScript [\d.]+, web\/tsconfig\.json\) \(web\/src\/cart\.ts:1\)/);
    expect(stderr).toContain("(mypy, api) (api/app/clock.py:5)");
  });
});

describe("zita baseline, with a type command", () => {
  const baselineOf = (root: string) => JSON.parse(readFileSync(join(root, ".zita/baseline.json"), "utf8")) as Baseline;

  test("records every error of every Python file under the flagged line; at the gates the old one stays quiet and a new one blocks", () => {
    const root = zitaRepo(pythonStack({ checker: "mypy", command: fakeMypy("{files}") }), { "api/app/old.py": 'def size() -> int:\n    big: int = "big"\n    return big\n' });

    const recorded = zita(root, "baseline");

    // The command is a step of its own: said when it starts and when it ends.
    expect(recorded.stderr).toMatch(/^zita baseline: started the type command of api\nzita baseline: finished the type command of api in [\d.]+ s: 1 finding\n$/);
    expect(recorded.stdout).toContain("- BLD-1 No type errors: 1 finding in 1 file");
    // The subject is the flagged line with its whitespace stripped, as for a TypeScript error: no line number.
    expect(baselineOf(root).checks["BLD-1"]!.entries).toEqual([{ file: "api/app/old.py", subjectHash: subjectKey(flaggedCode('big: int = "big"')), count: 1, text: 'big: int = "big"' }]);
    git(root, "add", ".");
    git(root, "commit", "-qm", "baseline", "--no-verify");

    // The old error moves down and is reindented: still old. The new one is the change's.
    write(root, "api/app/old.py", 'import os\n\n\ndef size() -> int:\n    if os.name:\n        big: int = "big"\n    return 1\n');
    expect(zita(root, "check", "commit")).toMatchObject({ code: 0 });
    write(root, "api/app/old.py", 'def size() -> int:\n    big: int = "big"\n    small: int = "small"\n    return big\n');
    const { code, stderr } = zita(root, "check", "commit");
    expect(code).toBe(1);
    expect(stderr).toContain("the checks found 1 blocking problem");
    expect(stderr).toContain("(api/app/old.py:3)");
    expect(stderr).not.toContain("(api/app/old.py:2)");
  });

  test("an error a teammate merged after the baseline is drift: the command runs on a copy of the base commit, and the commit goes on", () => {
    const root = zitaRepo(pythonStack({ checker: "mypy", command: fakeMypy("{files}") }));
    expect(zita(root, "baseline").stdout).toContain("- BLD-1 No type errors: nothing\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", "baseline", "--no-verify");
    // On the default branch, without the checks.
    write(root, "api/app/clock.py", BROKEN);
    git(root, "add", ".");
    git(root, "commit", "-qm", "a teammate's error", "--no-verify");

    git(root, "switch", "-qc", "work");
    write(root, "api/app/clock.py", `${BROKEN}\n\ndef tock() -> int:\n    return 2\n`);
    const result = zita(root, "check", "commit");

    expect(result.stdout).toContain("zita: drift, never blocking (1 finding).");
    expect(result.stdout).toContain("(mypy, api) (api/app/clock.py:5)");
    expect(result.code).toBe(0);
  });

  describe("with the checker's program in a virtual environment, a folder git ignores", () => {
    /**
     * A repo whose mypy sits in `api/.venv/bin`, with a baseline recorded
     * clean, then an error a teammate merged without the checks, then a
     * branch whose change touches the same file. The finding is not in the
     * baseline and its code is at the base commit, so only a run of the
     * command there can tell drift from new. `installed` is what the
     * project lists, or nothing when undefined.
     */
    function driftRepo(installed: string[] | undefined): string {
      const api = { language: "python", types: { checker: "mypy", command: [".venv/bin/mypy", "-O", "json", "{files}"] }, ...(installed === undefined ? {} : { installed }) };
      const root = zitaRepo(JSON.stringify({ version: 1, projects: { api } }), { ".gitignore": ".venv\n" });
      chmodSync(write(root, "api/.venv/bin/mypy", `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`), 0o755);
      expect(git(root, "status", "--short").stdout).toBe("");
      expect(zita(root, "baseline").stdout).toContain("- BLD-1 No type errors: nothing\n");
      git(root, "add", ".");
      git(root, "commit", "-qm", "baseline", "--no-verify");
      write(root, "api/app/clock.py", BROKEN);
      git(root, "add", ".");
      git(root, "commit", "-qm", "a teammate's error", "--no-verify");
      git(root, "switch", "-qc", "work");
      write(root, "api/app/clock.py", `${BROKEN}\n\ndef tock() -> int:\n    return 2\n`);
      return root;
    }

    test("listed in installed, the folder is linked into the copy of the base commit: BLD-1 runs there, and a teammate's error is drift", () => {
      const root = driftRepo([".venv"]);

      const result = zita(root, "check", "commit");

      expect(result.stdout).toContain("zita: drift, never blocking (1 finding).");
      expect(result.stdout).toContain("(mypy, api) (api/app/clock.py:5)");
      expect(result.stdout + result.stderr).not.toContain("could not run on the base commit");
      expect(result.code).toBe(0);
    });

    test("not listed, the copy does not hold the program: BLD-1 could not run on the base commit, the gate says so, and the error counts as new", () => {
      const root = driftRepo(undefined);

      const result = zita(root, "check", "commit");

      expect(result.stdout + result.stderr).toContain("zita: 1 check could not run on the base commit, so drift cannot be told from new there: what the baseline does not hold counts as new.");
      expect(result.stdout + result.stderr).toMatch(/- BLD-1: .*the type command of api: its program \.venv\/bin\/mypy is not found at /);
      expect(result.stdout).not.toContain("zita: drift, never blocking");
      expect(result.stderr).toContain("(mypy, api) (api/app/clock.py:5)");
      expect(result.code).toBe(1);
    });
  });

  test("does not record the type check as clean where its command's program is missing, or where no type command is set", () => {
    const missing = zitaRepo(pythonStack({ checker: "mypy", command: [".venv/bin/mypy", "-O", "json", "."] }));
    expect(zita(missing, "baseline").stdout).toContain(
      `- BLD-1 No type errors: it did not run here: the type command of api: its program .venv/bin/mypy is not found at ${join(missing, "api/.venv/bin/mypy")}. Install it, or fix it in .zita/stack.json`,
    );
    const unset = zitaRepo(pythonStack(null));
    expect(zita(unset, "baseline").stdout).toContain("- BLD-1 No type errors: it did not run here: not set in .zita/stack.json: projects.web.language, projects.api.types");
  });
});

describe("what is shown of a type command", () => {
  beforeEach(() => {
    vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** What `/zita status` says in the repo at `root`. */
  async function statusOf(root: string) {
    writeZitaHooks(root);
    const { commands } = loadExtension(zitaExtension);
    const ctx = makeContext(root);
    await commands.get("zita")!("status", ctx);
    return ctx.notifications.at(-1)!;
  }

  test("/zita status shows the project and the mypy version its command says, and the type check as running", async () => {
    const command = fakeMypy("{files}");
    const root = zitaRepo(JSON.stringify({ version: 1, projects: { web: {}, api: { language: "python", types: { checker: "mypy", command } } } }));

    const { message, level } = await statusOf(root);

    expect(message).toMatch(/BLD-1 +No type errors +applied +yes \(override\) +- +type check \(blocks\)\n/);
    expect(level).toBe("info");
    expect(message).toContain(
      `Checked at turn end, commit and push by the command their types.command names in .zita/stack.json, read as their types.checker says:\n- api: mypy 9.9.9; types.command ${command.join(" ")} (program at ${process.execPath})`,
    );
    expect(message).toContain(`- api: language python; types.checker mypy; types.command ${command.join(" ")}; no tests`);

    // A command that does not say its version is still listed, without one.
    const silent = write(makeDir("silent-"), "silent.mjs", "");
    const quiet = await statusOf(zitaRepo(JSON.stringify({ version: 1, projects: { web: {}, api: { language: "python", types: { checker: "mypy", command: [process.execPath, silent, "."] } } } })));
    expect(quiet.message).toContain(`- api: mypy, version not read (--version did not print it); types.command ${process.execPath} ${silent} . (program at ${process.execPath})`);
  });

  test("/zita status says where the type check is off: the setting to write, or the program that is not on this machine, which it flags", async () => {
    const unset = await statusOf(zitaRepo(JSON.stringify({ version: 1, projects: { web: {}, api: { language: "python" } } })));
    expect(unset.message).toMatch(/type check \(off: not set in \.zita\/stack\.json: projects\.web\.language, projects\.api\.types\)\n/);
    expect(unset.message).toContain("- api: off: not set in .zita/stack.json: projects.api.types (run the stack stage of /zita align-harness)");
    expect(unset.message).toContain("- api: language python; types not set; no tests");
    expect(unset.level).toBe("info");

    const root = zitaRepo(JSON.stringify({ version: 1, projects: { web: {}, api: { language: "python", types: { checker: "mypy", command: [".venv/bin/mypy", "-O", "json", "."] } } } }));
    const missing = await statusOf(root);
    expect(missing.message).toMatch(/type check \(off: tool missing\)\n/);
    expect(missing.message).toContain(`- api: off: the type command of api: its program .venv/bin/mypy is not found at ${join(root, "api/.venv/bin/mypy")}. Install it, or fix it in .zita/stack.json`);
    expect(missing.level).toBe("warning");
  });

  test("zita stack previews the checker, its command and where its program is, without running the command, and lists a Python project with no types as not set", () => {
    // A command that would leave a file behind if the preview ran it.
    const ran = join(makeDir("ran-"), "ran");
    const command = [process.execPath, write(makeDir("marker-"), "marker.mjs", `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(ran)}, "");\n`), "."];
    const root = zitaRepo(null);
    const proposal = write(makeDir("proposal-"), "stack.json", JSON.stringify({ version: 1, projects: { web: {}, api: { language: "python", types: { checker: "mypy", command } } } }));

    const named = zita(root, "stack", proposal);
    expect(named.stdout).toContain(`Project api (api): language python\n  types.checker mypy; types.command ${command.join(" ")} (program at ${process.execPath})\n`);
    expect(named.stdout).not.toContain("projects.api.types");
    expect(named.code).toBe(0);
    expect(existsSync(ran)).toBe(false);

    const unset = zita(root, "stack", write(makeDir("proposal-"), "stack.json", pythonStack(null)));
    expect(unset.stdout).toContain("Project api (api): language python\n  types: not set: the type check (BLD-1) skips this project\n");
    expect(unset.stdout).toMatch(/Not set \(\d+\): .*projects\.api\.types/);
    expect(unset.code).toBe(0);

    // A program that is not on this machine is said, and is not a mistake in the stack.
    const missing = zita(root, "stack", write(makeDir("proposal-"), "stack.json", pythonStack({ checker: "mypy", command: ["nowhere-mypy", "-O", "json", "."] })));
    expect(missing.stdout).toContain("  types.checker mypy; off: the type command of api: its program nowhere-mypy is not found on PATH. Install it, or fix it in .zita/stack.json\n");
    expect(missing.code).toBe(0);
  });

  test("the evidence for BLD-1 says where a command would check and cannot, and the tool check lists the command's program", async () => {
    const root = zitaRepo(JSON.stringify({ version: 1, projects: { web: { language: "typescript", typeConfig: "tsconfig.json" }, api: { language: "python", types: { checker: "mypy", command: [".venv/bin/mypy", "."] } } } }));
    const map = await readRoleMap(join(root, ".zita"));
    const stack = await readStack(join(root, ".zita"), map);
    const where = { stack, roles: map, env: process.env };
    const evidence = gatherEvidence({ roles: map, reviewers: null, rules: null, lint: null, unavailable: new Map(), stack, typeCommands: await locateTypeCommands(where) });

    expect(describeEvidence(evidence.find((entry) => entry.check.id === "BLD-1")!)).toBe("type check (can run); the type check is off in api: tool missing");
    const tools = await checkTools({ base: map.base, stack, roles: map });
    expect(tools.filter((tool) => tool.kind === "type-checker")).toEqual([
      { kind: "type-checker", name: "types.command of api", state: "missing", detail: expect.stringContaining("its program .venv/bin/mypy is not found at"), install: "install it, or fix it in .zita/stack.json" },
    ]);
  });
});

/** The machine's own mypy, when it has one: on `PATH`, or as a module of its `python3`. */
const REAL: readonly string[] | null =
  spawnSync("mypy", ["--version"], { encoding: "utf8" }).status === 0 ? ["mypy"] : spawnSync("python3", ["-m", "mypy", "--version"], { encoding: "utf8" }).status === 0 ? ["python3", "-m", "mypy"] : null;

describe.skipIf(REAL === null)("with the machine's own mypy, on a small Python project", () => {
  const real = (...args: string[]) => [...(REAL ?? []), "-O", "json", "--no-incremental", ...args];
  const ADD = "def add(a: int, b: int) -> int:\n    return a + b\n";
  const files = { ".gitignore": ".mypy_cache\n__pycache__\n", "api/app/__init__.py": "", "api/app/add.py": ADD, "api/app/total.py": "from app.add import add\n\ntotal: int = add(1, 2)\n" };

  test("an error the change made in the file it touched stops the commit, through {files}", () => {
    const root = zitaRepo(pythonStack({ checker: "mypy", command: real("{files}") }), files);
    write(root, "api/app/add.py", `${ADD}\n\nwrong: int = add("a", 1)\n`);

    const { code, stderr } = zita(root, "check", "commit");

    expect(code).toBe(1);
    expect(stderr).toContain('- BLD-1 · No type errors: Argument 1 to "add" has incompatible type "str"; expected "int" [arg-type] (mypy, api) (api/app/add.py:5) → quality-check › Fixing, not passing');
  });

  test("an error the change causes in a file that imports the changed one is found by the command that checks the whole project", () => {
    const root = zitaRepo(pythonStack({ checker: "mypy", command: real(".") }), files);
    write(root, "api/app/add.py", "def add(a: int, b: int) -> str:\n    return str(a + b)\n");

    const { code, stderr } = zita(root, "check", "commit");

    expect(code).toBe(1);
    expect(stderr).toMatch(/- BLD-1 · No type errors: Incompatible types in assignment .* \[assignment\] \(mypy, api\) \(api\/app\/total\.py:3\)/);
  });

  test("/zita status shows the version this mypy says", async () => {
    vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
    const root = zitaRepo(pythonStack({ checker: "mypy", command: real(".") }), files);
    writeZitaHooks(root);
    const { commands } = loadExtension(zitaExtension);
    const ctx = makeContext(root);
    await commands.get("zita")!("status", ctx);
    vi.unstubAllEnvs();
    expect(ctx.notifications.at(-1)!.message).toMatch(/- api: mypy \d+\.\d+[\w.+]*; types\.command /);
  });
});
