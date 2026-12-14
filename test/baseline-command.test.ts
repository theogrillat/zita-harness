/**
 * Command seam: `zita baseline` on temporary git repos, run as the built
 * command. It records what is already wrong in `.zita/baseline.json`, only for
 * a person, and `--shrink` only ever removes.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vitest";
import { takeRunSlot } from "../src/run-slots.ts";
import { fingerprintOf, readBaseline, type Baseline } from "../src/baseline.ts";
import { readDefinitions } from "../src/baseline-run.ts";
import { findingId, flaggedCode, named, subjectKey } from "../src/turn-end/findings.ts";
import { makeDir, write, writeRoles } from "./helpers.ts";
import { checkAtTurnEnd } from "./turn-end-check.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");

const home = makeDir("zita-home-");
const globalConfig = join(home, "gitconfig");
writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
/** A person in a terminal outside pi: no `PI_CODING_AGENT`, no user git config, zita's files in a throwaway folder. */
const env: NodeJS.ProcessEnv = { ...process.env, ZITA_HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1", PI_CODING_AGENT: undefined };

function run(args: readonly string[], cwd: string, runEnv: NodeJS.ProcessEnv = env) {
  const result = spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", env: runEnv });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}
const git = (cwd: string, ...args: string[]) => run(["git", ...args], cwd);
const zita = (cwd: string, ...args: string[]) => run([process.execPath, CLI, ...args], cwd);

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

/** A repo with zita on, `checks` applied and blocking, the cast rule, and `files` committed. */
function zitaRepo(checks: readonly string[], files: Record<string, string>): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(checks.map((id) => [id, { status: "applied", blocking: true }])) }));
  write(root, ".zita/rules/casts.yml", castRule);
  writeRoles(root);
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  git(root, "add", ".");
  expect(git(root, "commit", "-qm", "start").code).toBe(0);
  return root;
}

const baselineText = (root: string) => readFileSync(join(root, ".zita/baseline.json"), "utf8");
const baselineOf = (root: string) => JSON.parse(baselineText(root)) as Baseline;
const head = (root: string) => git(root, "rev-parse", "HEAD").stdout.trim();
const castHash = (code: string) => subjectKey(flaggedCode(code));

/** Whether the process `pid` is gone, within a few seconds. */
async function gone(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 50; tries += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((settle) => setTimeout(settle, 100));
  }
  return false;
}

/** The fingerprint `zita baseline` gives `check` in `root`, read through the same readers. */
async function fingerprintIn(root: string, check: string): Promise<string> {
  return fingerprintOf(check, await readDefinitions(join(root, ".zita")));
}

describe("zita baseline", () => {
  test("records every finding of every applied check, over the whole repo, sorted, one entry per line", async () => {
    const root = zitaRepo(["DAT-6", "DES-20", "CTX-1"], {
      "src/orders.ts": "export const a = input as Order;\nexport const b = input as Order;\nexport const c = other as Item;\n",
      "src/utils.ts": "export const d = 1;\n",
    });

    const result = zita(root, "baseline", "--quiet");

    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Recorded 2 checks in");
    expect(result.stdout).toContain("- DAT-6 No blind casts: 3 findings in 1 file; worst: src/orders.ts 3");
    expect(result.stdout).toContain("- DES-20 Names that say what it does: 1 finding in 1 file; worst: src/utils.ts 1");
    // A check of the change alone has no old code to record.
    expect(result.stdout).toMatch(/Not recorded:\n- CTX-1 Size of the change: a baseline leaves it out/);
    const commit = head(root);
    const desHash = subjectKey(named("utils.ts"));
    // The exact shape, line by line.
    const lines = baselineText(root).split("\n");
    expect(lines.slice(0, 7)).toEqual(["{", '  "version": 1,', '  "checks": {', '    "DAT-6": {', `      "commit": "${commit}",`, `      "fingerprint": "${await fingerprintIn(root, "DAT-6")}",`, '      "entries": [']);
    // A rule's finding is its matched code: the same cast twice is one entry, counted twice.
    const casts = [
      { text: "input as Order", count: 2 },
      { text: "other as Item", count: 1 },
    ]
      .map((cast) => ({ ...cast, hash: castHash(cast.text) }))
      .toSorted((left, right) => left.hash.localeCompare(right.hash));
    expect(lines.slice(7, 9)).toEqual(
      casts.map(({ hash, text, count }, index) => `        {"file":"src/orders.ts","subjectHash":"${hash}","count":${String(count)},"text":"${text}"}${index < 1 ? "," : ""}`),
    );
    expect(lines.slice(9, 15)).toEqual(["      ]", "    },", '    "DES-20": {', `      "commit": "${commit}",`, `      "fingerprint": "${await fingerprintIn(root, "DES-20")}",`, '      "entries": [']);
    expect(lines[15]).toMatch(new RegExp(`^ {8}\\{"file":"src/utils\\.ts","subjectHash":"${desHash}","count":1,"text":".+"\\}$`));
    expect(lines.slice(16)).toEqual(["      ]", "    }", "  }", "}", ""]);
    expect((await readBaseline(join(root, ".zita"))).kind).toBe("valid");
  });

  test("the code scans read the projects the stack names, in each language: a Python finding and a TypeScript one land in the baseline", () => {
    const setup = Array.from({ length: 9 }, (_, index) => `    value${String(index)} = ${String(index)}`).join("\n");
    const root = makeDir();
    git(root, "init", "-q");
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "TST-13": { status: "applied" }, "DAT-1": { status: "applied" } } }));
    writeRoles(root, [
      { name: "web", root: "web", roles: { core: { include: ["src/**"] }, test: { include: ["**/*.test.ts"] } } },
      { name: "api", root: "api", roles: { core: { include: ["app/**"] }, test: { include: ["tests/**"] } } },
    ]);
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { web: { language: "typescript", typeConfig: "config/tsconfig.app.json" }, api: { language: "python" } }, code: { testCalls: ["test"] } }));
    write(root, "web/config/tsconfig.app.json", JSON.stringify({ compilerOptions: { strict: true }, include: ["../src"] }));
    write(root, "web/src/panel.ts", 'export interface Panel { open: boolean; busy: boolean; error: "x" | null }\n');
    write(root, "api/app/clock.py", "def now():\n    return 1\n");
    write(root, "api/tests/test_clock.py", `def test_now():\n${setup}\n    assert now() == 1\n`);
    git(root, "add", ".");
    expect(git(root, "commit", "-qm", "start").code).toBe(0);

    const result = zita(root, "baseline", "--quiet");

    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain("Not recorded");
    const { checks } = baselineOf(root);
    expect(checks["TST-13"]!.entries.map((entry) => entry.file)).toEqual(["api/tests/test_clock.py"]);
    expect(checks["DAT-1"]!.entries.map((entry) => entry.file)).toEqual(["web/src/panel.ts"]);
  });

  test("says on stderr when each step starts and ends, with the time it took; the summary on stdout is the same, and --quiet says nothing", () => {
    const root = zitaRepo(["DAT-6", "DES-20", "DAT-1"], {
      "src/orders.ts": "export const a = input as Order;\nexport const b = input as Order;\n",
      "src/utils.ts": "export const d = 1;\n",
    });

    const quiet = zita(root, "baseline", "--quiet");
    const told = zita(root, "baseline");

    expect(quiet).toMatchObject({ code: 0, stderr: "" });
    expect(told.code).toBe(0);
    expect(told.stdout).toBe(quiet.stdout);
    const time = String.raw`in \d+(\.\d)? s`;
    expect(told.stderr.split("\n").filter((line) => line !== "")).toEqual([
      "zita baseline: started DES-20 Names that say what it does",
      expect.stringMatching(new RegExp(`^zita baseline: finished DES-20 Names that say what it does ${time}: 1 finding$`)),
      "zita baseline: started the code scans",
      expect.stringMatching(new RegExp(`^zita baseline: finished the code scans ${time}: 0 findings$`)),
      "zita baseline: started the rules",
      expect.stringMatching(new RegExp(`^zita baseline: finished the rules ${time}: 2 findings$`)),
    ]);
  });

  test("a test command that runs past its time limit is stopped with what it started: not recorded, with why, and the turn end blocks: it did not run", async () => {
    const pids = makeDir("zita-pids-");
    const pidFile = join(pids, "sleeper.pid");
    const root = zitaRepo(["BLD-2"], {
      // A file that plays a role: the related command gets it as a changed file.
      "src/orders.ts": "export const a = 0;\n",
      // The runner starts a child that would outlive it, and waits for it.
      "hang.sh": `#!/bin/sh\nsleep 600 &\necho $! > "${pidFile}"\nwait\n`,
      ".zita/stack.json": JSON.stringify({ version: 1, projects: { app: { tests: { command: ["./hang.sh", "{junit}"], related: ["./hang.sh", "{junit}", "{changed}"] } } } }),
      ".zita/thresholds.json": JSON.stringify({ thresholds: { "test-command-seconds-max": 1 } }),
    });
    chmodSync(join(root, "hang.sh"), 0o755);
    git(root, "commit", "-qam", "runnable");

    const result = zita(root, "baseline");

    expect(result.code).toBe(0);
    const why =
      "the test command of app (./hang.sh {junit} {changed}) ran past its time limit of 1 s, and it and what it started were stopped. If it needs longer, raise test-command-seconds-max in .zita/thresholds.json";
    expect(result.stdout).toContain(`Not recorded:\n- BLD-2 Tests pass: the check itself failed, so it did not run: ${why}`);
    expect(result.stderr).toContain("zita baseline: started the test command of app\n");
    expect(result.stderr).toMatch(/zita baseline: the test command of app did not run, after \d+(\.\d)? s: the test command of app \(\.\/hang\.sh \{junit\} \{changed\}\) ran past/);
    const sleeper = Number(readFileSync(pidFile, "utf8").trim());
    expect(await gone(sleeper)).toBe(true);

    git(root, "switch", "-qc", "work");
    write(root, "src/orders.ts", "export const a = 1;\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", "work");
    const checked = await checkAtTurnEnd(root, env);
    expect(checked.blocked).toBe(true);
    expect(checked.text).toContain(`- BLD-2 · the check itself failed, so it did not run: ${why} [`);
    expect(await gone(Number(readFileSync(pidFile, "utf8").trim()))).toBe(true);
  });

  test("waits for a free run slot on the host before it checks anything, says so on stderr, and records once the slot frees", async () => {
    const root = zitaRepo(["DAT-6"], { "src/orders.ts": "export const a = input as Order;\n" });
    const ownHome = makeDir("zita-home-");
    write(ownHome, "host.json", JSON.stringify({ runSlots: 1 }));
    const held = await takeRunSlot(() => undefined, { env: { ZITA_HOME: ownHome } });
    const child = spawn(process.execPath, [CLI, "baseline"], { cwd: root, env: { ...env, ZITA_HOME: ownHome } });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const ended = new Promise<number | null>((settle) => child.on("close", settle));

    await vi.waitFor(() => expect(stderr).toContain("zita baseline: started waiting for a free run slot on this machine, position 1 in the queue"), { timeout: 10_000, interval: 50 });
    await new Promise((settle) => setTimeout(settle, 500));
    // No step but the wait has started.
    expect(stderr.split("\n").filter((line) => line.includes("started") && !line.includes("waiting"))).toEqual([]);
    expect(existsSync(join(root, ".zita/baseline.json"))).toBe(false);

    await held.release();
    expect(await ended).toBe(0);
    expect(stderr).toMatch(/zita baseline: finished waiting for a free run slot on this machine, position 1 in the queue in [\d.]+ s/);
    expect(baselineOf(root).checks["DAT-6"]?.entries).toHaveLength(1);
  });

  test("with no stack.json, a code scan and the type check are not recorded as clean: each says which setting is missing", () => {
    const root = zitaRepo(["DAT-1", "BLD-1"], { "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }), "src/n.ts": "export const n: number = 'x';\n" });

    const result = zita(root, "baseline");

    expect(result.stdout).toContain("- DAT-1 Count the possible states: it did not run here: not set in .zita/stack.json: projects.app.language");
    expect(result.stdout).toContain("- BLD-1 No type errors: it did not run here: not set in .zita/stack.json: projects.app.language");
    expect(existsSync(join(root, ".zita/baseline.json")) ? Object.keys(baselineOf(root).checks) : []).toEqual([]);
  });

  test("reads every file as new: one with more than ten findings keeps them all", () => {
    const many = Array.from({ length: 12 }, (_, index) => `export const v${String(index)} = input as T${String(index)};`).join("\n");
    const root = zitaRepo(["DAT-6"], { "src/many.ts": `${many}\n` });
    expect(zita(root, "baseline").code).toBe(0);
    expect(baselineOf(root).checks["DAT-6"]!.entries).toHaveLength(12);
  });

  test("refuses in the agent's shell, and writes nothing", () => {
    const root = zitaRepo(["DAT-6"], { "src/orders.ts": "export const a = input as Order;\n" });
    for (const args of [[], ["--shrink"], ["--check", "DAT-6"], ["--add", "abcd1234", "--reason", "old"]]) {
      const refused = run([process.execPath, CLI, "baseline", ...args], root, { ...env, PI_CODING_AGENT: "true" });
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("Refused: only a person writes the baseline");
    }
    expect(existsSync(join(root, ".zita/baseline.json"))).toBe(false);
  });

  test("--check records one check again and leaves the others as they are", () => {
    const root = zitaRepo(["DAT-6", "DES-20"], { "src/orders.ts": "export const a = input as Order;\n", "src/utils.ts": "export const d = 1;\n" });
    expect(zita(root, "baseline").code).toBe(0);
    const before = baselineOf(root);
    write(root, "src/orders.ts", "export const a = input as Order;\nexport const b = input as Item;\n");
    write(root, "src/helpers.ts", "export const e = 1;\n");
    // A check is recorded at a commit: uncommitted code outside .zita/ is refused.
    const dirty = zita(root, "baseline", "--check", "DAT-6");
    expect(dirty.code).toBe(1);
    expect(dirty.stderr).toContain("Not recorded: 2 files outside .zita/ differ from the last commit, and a check is recorded at a commit. Commit or stash them first:");
    expect(zita(root, "baseline").code).toBe(1);
    git(root, "add", ".");
    git(root, "commit", "-qm", "more");

    const again = zita(root, "baseline", "--check", "dat-6");

    expect(again.code).toBe(0);
    expect(again.stdout).toContain("Recorded DAT-6 No blind casts again in");
    expect(baselineOf(root).checks["DAT-6"]).toMatchObject({ commit: head(root), entries: [expect.anything(), expect.anything()] });
    expect(baselineOf(root).checks["DES-20"]).toEqual(before.checks["DES-20"]);

    expect(zita(root, "baseline", "--check", "TST-1")).toMatchObject({ code: 1, stderr: expect.stringContaining("TST-1 A refactor breaks no test was not recorded") });
    expect(zita(root, "baseline", "--check", "NOPE-1")).toMatchObject({ code: 1, stderr: "NOPE-1 is not a zita check ID.\n" });
  });

  test("--shrink removes what was fixed, lowers a count, and never adds", () => {
    const root = zitaRepo(["DAT-6"], {
      "src/orders.ts": "const a = input as Order;\nconst b = input as Order;\nexport const c = other as Item;\n",
    });
    expect(zita(root, "baseline").code).toBe(0);
    // One copy of a fixed, the other cast fixed, and a new cast written.
    write(root, "src/orders.ts", "const a = input as Order;\nexport const n = fresh as New;\n");

    const shrunk = zita(root, "baseline", "--shrink");

    expect(shrunk.code).toBe(0);
    expect(shrunk.stdout).toContain("- DAT-6 No blind casts: 2 findings fewer, 1 left");
    expect(baselineOf(root).checks["DAT-6"]!.entries).toEqual([
      { file: "src/orders.ts", subjectHash: castHash("input as Order"), count: 1, text: "input as Order" },
    ]);
    // Nothing left to remove: the new cast is still not added.
    const again = zita(root, "baseline", "--shrink");
    expect(again.stdout).toContain("every entry still holds");
    expect(baselineOf(root).checks["DAT-6"]!.entries).toHaveLength(1);
  });

  test("--shrink leaves a stale check as it was", () => {
    const root = zitaRepo(["DAT-6"], { "src/orders.ts": "export const a = input as Order;\nexport const c = other as Item;\n" });
    expect(zita(root, "baseline").code).toBe(0);
    const before = baselineOf(root);
    // The rule changed: its findings now come from another definition.
    write(root, ".zita/rules/casts.yml", castRule.replace("roles: [domain]", "roles: [domain, test]"));
    write(root, "src/orders.ts", "export const a = input as Order;\n");

    const shrunk = zita(root, "baseline", "--shrink");

    expect(shrunk.code).toBe(0);
    expect(shrunk.stdout).toContain("- DAT-6 No blind casts: stale: its definition changed since it was recorded; `zita baseline --check DAT-6` records it again");
    expect(baselineOf(root)).toEqual(before);
  });

  test("--shrink settles a merge conflict, keeping the entries both sides have", () => {
    const root = zitaRepo(["DAT-6"], {
      "src/a.ts": "export const a = input as A;\n",
      "src/b.ts": "export const b = input as B;\n",
      "src/c.ts": "export const c = input as C;\n",
    });
    expect(zita(root, "baseline").code).toBe(0);
    git(root, "add", ".");
    git(root, "commit", "-qm", "baseline");
    // Each side fixes a different cast and shrinks its baseline.
    git(root, "switch", "-qc", "left");
    write(root, "src/a.ts", "export const a = parse(input);\n");
    expect(zita(root, "baseline", "--shrink").code).toBe(0);
    git(root, "commit", "-qam", "fix a");
    git(root, "switch", "-q", "main");
    write(root, "src/c.ts", "export const c = parse(input);\n");
    expect(zita(root, "baseline", "--shrink").code).toBe(0);
    git(root, "commit", "-qam", "fix c");
    expect(git(root, "merge", "-q", "left").code).not.toBe(0);
    expect(baselineText(root)).toContain("<<<<<<<");

    const settled = zita(root, "baseline", "--shrink");

    expect(settled.code).toBe(0);
    expect(settled.stdout).toContain("The merge conflict is settled: only the entries both sides had are kept.");
    expect(baselineText(root)).not.toContain("<<<<<<<");
    expect(baselineOf(root).checks["DAT-6"]!.entries).toEqual([
      { file: "src/b.ts", subjectHash: castHash("input as B"), count: 1, text: "input as B" },
    ]);
  });

  test("--add takes one finding by the ID the turn end shows, and needs a reason", async () => {
    const root = zitaRepo(["DAT-6"], { "src/orders.ts": "export const a = input as Order;\n" });
    expect(zita(root, "baseline").code).toBe(0);
    git(root, "add", ".");
    git(root, "commit", "-qm", "baseline");
    write(root, "src/orders.ts", "export const a = input as Order;\nexport const n = fresh as New;\n");
    const id = findingId({ check: "DAT-6", file: "src/orders.ts", subjectHash: castHash("fresh as New") });
    // The turn end shows the ID a person needs.
    expect((await checkAtTurnEnd(root, env)).text).toContain(`(src/orders.ts:2) → choose-the-right-state [${id}]`);

    expect(zita(root, "baseline", "--add", id)).toMatchObject({ code: 2, stderr: "--add needs a reason: `--add <id> --reason <text>`.\n" });
    expect(zita(root, "baseline", "--add", id, "--reason")).toMatchObject({ code: 2 });
    expect(zita(root, "baseline", "--add", "DAT-6", "--reason", "old")).toMatchObject({ code: 1, stderr: expect.stringContaining("--add takes one finding's ID, not a check ID") });
    expect(zita(root, "baseline", "--add", "0000aaaa", "--reason", "old")).toMatchObject({ code: 1, stderr: expect.stringContaining("No finding today has the ID 0000aaaa.") });

    const added = zita(root, "baseline", "--add", id, "--reason", "the", "vendor", "types", "it", "as", "any");
    expect(added.code).toBe(0);
    expect(added.stdout).toContain(`Added ${id} to DAT-6 No blind casts`);
    expect(baselineOf(root).checks["DAT-6"]!.entries).toContainEqual({
      file: "src/orders.ts",
      subjectHash: castHash("fresh as New"),
      count: 1,
      reason: "the vendor types it as any",
      text: "fresh as New",
    });
    expect(baselineOf(root).checks["DAT-6"]!.entries).toHaveLength(2);
    expect(zita(root, "baseline", "--add", id, "--reason", "again")).toMatchObject({ code: 1, stderr: expect.stringContaining("already holds") });
    // Recording the check again keeps the reason of an entry still there.
    git(root, "commit", "-qam", "new cast");
    expect(zita(root, "baseline", "--check", "DAT-6").code).toBe(0);
    expect(baselineOf(root).checks["DAT-6"]!.entries.find((entry) => entry.reason !== undefined)?.reason).toBe("the vendor types it as any");
  });

  test("--add refuses a finding whose check has no baseline yet", () => {
    const root = zitaRepo(["DAT-6", "DES-20"], { "src/orders.ts": "export const a = input as Order;\n" });
    expect(zita(root, "baseline", "--check", "DES-20").code).toBe(0);
    const id = findingId({ check: "DAT-6", file: "src/orders.ts", subjectHash: castHash("input as Order") });
    expect(zita(root, "baseline", "--add", id, "--reason", "old")).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("DAT-6 No blind casts has no baseline yet: `zita baseline --check DAT-6` records it"),
    });
  });

  test("--shrink and --add need a valid baseline; a full record replaces an invalid one", () => {
    const root = zitaRepo(["DAT-6"], { "src/orders.ts": "export const a = input as Order;\n" });
    expect(zita(root, "baseline", "--shrink")).toMatchObject({ code: 1, stderr: expect.stringContaining("to shrink. `zita baseline` records one.") });
    write(root, ".zita/baseline.json", "{ nope");
    expect(zita(root, "baseline", "--shrink")).toMatchObject({ code: 1, stderr: expect.stringContaining("is invalid: not valid JSON") });
    // Only .zita/ differs from the last commit: recording is allowed.
    expect(zita(root, "baseline").code).toBe(0);
    expect(baselineOf(root).checks["DAT-6"]!.entries).toHaveLength(1);
  });

  test("outside a repo with zita on, says why and writes nothing", () => {
    const root = makeDir();
    git(root, "init", "-q");
    expect(zita(root, "baseline")).toMatchObject({ code: 1, stderr: expect.stringContaining("zita is off: no .zita/ directory") });
  });
});
