/**
 * The run on the base commit, on temporary git repos: the checks run on a
 * copy of that commit with the `.zita/` of the working tree, and what they
 * find is kept by base commit and by the check's fingerprint.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { baseRunFile, baseRunner, baseRunsHome, startedEarly, withBaseTree } from "../../src/turn-end/base-run.ts";
import type { AskedFiles, AtBase } from "../../src/turn-end/ratchet.ts";
import { baseRunStatus, describeBaseRunEvent, showBaseRun, MAX_STATUS_LENGTH, type BaseRunEvent } from "../../src/turn-end/base-run-progress.ts";
import { flaggedCode, subjectKey } from "../../src/turn-end/findings.ts";
import { takeRunSlot } from "../../src/run-slots.ts";
import { makeDir, write, writeRoles } from "../helpers.ts";

const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8" }).trim();

const castRule = (matcher = "kind: as_expression") => `id: no-blind-casts
check: DAT-6
roles: [domain]
language: TypeScript
message: A cast tells the compiler to stop checking.
rule:
  ${matcher}
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const user = parse(input);
`;

/** A repo whose `.zita/` sits in `inside` (the git root when empty), with one cast committed. Returns where a run reads. */
function repo(inside = "") {
  const gitRoot = makeDir();
  git(gitRoot, "init", "-q");
  const base = join(gitRoot, inside);
  write(base, ".zita/zita.json", '{"version":1}');
  write(base, ".zita/checks.json", JSON.stringify({ checks: { "DAT-6": { status: "applied" }, "SIM-1": { status: "applied" } } }));
  write(base, ".zita/rules/casts.yml", castRule());
  writeRoles(base);
  write(base, "src/orders.ts", "export const a = input as Order;\n");
  git(gitRoot, "add", "-A");
  git(gitRoot, "commit", "-qm", "start");
  return { gitRoot, base, zitaDir: join(base, ".zita"), stateDir: makeDir("zita-state-"), commit: git(gitRoot, "rev-parse", "HEAD") };
}

const hashOf = (code: string) => subjectKey(flaggedCode(code));

describe("the run on the base commit", () => {
  test("finds what the check finds there, not what the working tree holds now, and leaves the checkout alone", async () => {
    const place = repo();
    // The working tree moved on: the base commit did not.
    write(place.base, "src/orders.ts", "export const a = input as Order;\nexport const b = other as Item;\n");
    const before = git(place.gitRoot, "status", "--porcelain");
    const run = baseRunner({ ...place, commit: () => place.commit, fingerprint: () => "f1" });

    const answers = await run(["DAT-6"]);

    expect(answers.get("DAT-6")).toEqual({ kind: "ran", findings: [{ file: "src/orders.ts", subjectHash: hashOf("input as Order"), count: 1 }] });
    expect(git(place.gitRoot, "status", "--porcelain")).toBe(before);
    expect(git(place.gitRoot, "worktree", "list").split("\n")).toHaveLength(1);
    // The copy is gone; only what the check found is kept.
    expect(readdirSync(place.stateDir)).toEqual([baseRunFile(place.commit)]);
  });

  test("keeps the ten base commits most recently used, and reads none kept for another stack", async () => {
    const place = repo();
    const old = Array.from({ length: 10 }, (_, index) => baseRunFile(index.toString(16).padStart(40, "0")));
    old.forEach((name, index) => {
      write(place.stateDir, name, "{}");
      utimesSync(join(place.stateDir, name), 1000 + index, 1000 + index);
    });
    const run = () => baseRunner({ ...place, commit: () => place.commit, fingerprint: () => "f1" })(["DAT-6"]);

    await run();

    // The oldest went; the run just kept stays.
    expect(readdirSync(place.stateDir).toSorted()).toEqual([...old.slice(1), baseRunFile(place.commit)].toSorted());
    // Another stack in the checkout that asks: what was kept does not answer it.
    const kept = join(place.stateDir, baseRunFile(place.commit));
    const mark = JSON.parse(readFileSync(kept, "utf8")) as { checks: Record<string, { findings: { count: number }[] }> };
    mark.checks["DAT-6"]!.findings[0]!.count = 7;
    writeFileSync(kept, JSON.stringify(mark));
    write(place.base, ".zita/stack.json", JSON.stringify({ version: 1, projects: {} }));
    expect((await run()).get("DAT-6")).toMatchObject({ kind: "ran", findings: [{ count: 1 }] });
  });

  test("every worktree of a repo keeps its runs in one folder, one per .zita/ of the repo", () => {
    const place = repo();
    const other = join(makeDir("zita-worktree-"), "other");
    git(place.gitRoot, "worktree", "add", "-q", other);
    const env = { ZITA_HOME: makeDir("zita-home-") };

    const shared = baseRunsHome(place.gitRoot, place.zitaDir, env);
    expect(baseRunsHome(other, join(other, ".zita"), env)).toBe(shared);
    expect(shared.startsWith(join(env.ZITA_HOME, "base-runs"))).toBe(true);
    // A .zita/ in a subfolder reads files from there: its runs are kept apart.
    write(place.gitRoot, "app/.zita/zita.json", '{"version":1}');
    expect(baseRunsHome(place.gitRoot, join(place.gitRoot, "app/.zita"), env)).not.toBe(shared);
  });

  test("runs with the .zita/ of the working tree: the definitions of today on the code of then", async () => {
    const place = repo();
    write(place.base, "src/orders.ts", "export const a = input satisfies Order;\n");
    git(place.gitRoot, "add", "-A");
    git(place.gitRoot, "commit", "-qm", "satisfies");
    const commit = git(place.gitRoot, "rev-parse", "HEAD");
    // Not committed: the rule now flags `satisfies`, which the base commit's own rule does not.
    write(place.base, ".zita/rules/casts.yml", castRule("kind: satisfies_expression"));

    const answers = await baseRunner({ ...place, commit: () => commit, fingerprint: () => "f1" })(["DAT-6"]);

    expect(answers.get("DAT-6")).toEqual({ kind: "ran", findings: [{ file: "src/orders.ts", subjectHash: hashOf("input satisfies Order"), count: 1 }] });
  });

  test("works where .zita/ sits below the git root: paths are relative to its folder", async () => {
    const place = repo("apps/web");

    const answers = await baseRunner({ ...place, commit: () => place.commit, fingerprint: () => "f1" })(["DAT-6"]);

    expect(answers.get("DAT-6")).toEqual({ kind: "ran", findings: [{ file: "src/orders.ts", subjectHash: hashOf("input as Order"), count: 1 }] });
  });

  test("reads the copy through the stack: a TypeScript project with its named typeConfig, and a Python one, in the code scans and the type check", async () => {
    const gitRoot = makeDir();
    git(gitRoot, "init", "-q");
    write(gitRoot, ".zita/zita.json", '{"version":1}');
    write(gitRoot, ".zita/checks.json", JSON.stringify({ checks: { "DAT-1": { status: "applied" }, "TST-13": { status: "applied" }, "BLD-1": { status: "applied" } } }));
    writeRoles(gitRoot, [
      { name: "web", root: "web", roles: { core: { include: ["src/**"] } } },
      { name: "api", root: "api", roles: { core: { include: ["app/**"] }, test: { include: ["tests/**"] } } },
    ]);
    write(gitRoot, ".zita/stack.json", JSON.stringify({ version: 1, projects: { web: { language: "typescript", typeConfig: "config/tsconfig.app.json" }, api: { language: "python" } }, code: { testCalls: ["test"] } }));
    write(gitRoot, "web/config/tsconfig.app.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["../src"] }));
    write(gitRoot, "web/src/panel.ts", 'export interface Panel { open: boolean; busy: boolean; error: "x" | null }\nexport const n: number = "one";\n');
    const setup = Array.from({ length: 9 }, (_, index) => `    value${String(index)} = ${String(index)}`).join("\n");
    write(gitRoot, "api/tests/test_clock.py", `def test_now():\n${setup}\n    assert True\n`);
    git(gitRoot, "add", "-A");
    git(gitRoot, "commit", "-qm", "start");
    const place = { gitRoot, zitaDir: join(gitRoot, ".zita"), stateDir: makeDir("zita-state-") };
    // The working tree is clean now: what is found comes from the base commit.
    write(gitRoot, "web/src/panel.ts", "export const n = 1;\n");
    write(gitRoot, "api/tests/test_clock.py", "def test_now():\n    assert True\n");

    const answers = await baseRunner({ ...place, commit: () => git(gitRoot, "rev-parse", "HEAD"), fingerprint: () => "f1" })(["DAT-1", "TST-13", "BLD-1"]);

    const filesOf = (check: string) => {
      const answer = answers.get(check);
      return answer?.kind === "ran" ? answer.findings.map((finding) => finding.file) : answer;
    };
    expect(filesOf("DAT-1")).toEqual(["web/src/panel.ts"]);
    expect(filesOf("TST-13")).toEqual(["api/tests/test_clock.py"]);
    expect(filesOf("BLD-1")).toEqual(["web/src/panel.ts"]);
  });

  test("a check runs there once per base commit and fingerprint: the next ask reads what was kept", async () => {
    const place = repo();
    const run = (fingerprint: string, commit = place.commit) => baseRunner({ ...place, commit: () => commit, fingerprint: () => fingerprint })(["DAT-6"]);
    await run("f1");
    const file = join(place.stateDir, baseRunFile(place.commit));
    const kept = JSON.parse(readFileSync(file, "utf8")) as { commit: string; checks: Record<string, { fingerprint: string; findings: { count: number }[] }> };
    // Kept by the check's fingerprint, and by what the copy read from this checkout: its stack and lockfiles.
    expect(kept).toMatchObject({ version: 1, commit: place.commit, checks: { "DAT-6": { fingerprint: expect.stringMatching(/^f1 from [0-9a-f]{16}$/) } } });
    // A mark no run would write shows which answers are read from the file.
    kept.checks["DAT-6"]!.findings[0]!.count = 7;
    writeFileSync(file, JSON.stringify(kept));

    expect((await run("f1")).get("DAT-6")).toMatchObject({ kind: "ran", findings: [{ count: 7 }] });
    // Another definition of the check, or another base commit: it runs again.
    expect((await run("f2")).get("DAT-6")).toMatchObject({ kind: "ran", findings: [{ count: 1 }] });
    writeFileSync(file, JSON.stringify(kept));
    write(place.base, "src/more.ts", "export const m = 1;\n");
    git(place.gitRoot, "add", "-A");
    git(place.gitRoot, "commit", "-qm", "more");
    const next = git(place.gitRoot, "rev-parse", "HEAD");
    expect((await run("f1", next)).get("DAT-6")).toMatchObject({ kind: "ran", findings: [{ count: 1 }] });
    // Both base commits are kept: back on the first, it is read from the file.
    expect(readdirSync(place.stateDir).toSorted()).toEqual([baseRunFile(place.commit), baseRunFile(next)].toSorted());
    expect((await run("f1")).get("DAT-6")).toMatchObject({ kind: "ran", findings: [{ count: 7 }] });
  });

  test("a check that cannot run there fails with its reason, and is not kept: the next gate tries again", async () => {
    const place = repo();
    const run = baseRunner({ ...place, commit: () => place.commit, fingerprint: () => "f1" });

    const answers = await run(["SIM-1", "DAT-6"]);

    // The dead-code check reads the code from a manifest the stack lists, and it lists none.
    expect(answers.get("SIM-1")).toEqual({ kind: "failed", reason: "not set in .zita/stack.json: projects.<p>.manifests (run the stack stage of /zita align-harness)" });
    expect(answers.get("DAT-6")).toMatchObject({ kind: "ran" });
    const kept = JSON.parse(readFileSync(join(place.stateDir, baseRunFile(place.commit)), "utf8")) as { checks: Record<string, unknown> };
    expect(Object.keys(kept.checks)).toEqual(["DAT-6"]);
  });

  test("a base commit that cannot be read or copied fails every check asked for, with the reason", async () => {
    const place = repo();
    const unreadable = baseRunner({
      ...place,
      commit: () => {
        throw new Error("git merge-base failed");
      },
      fingerprint: () => "f1",
    });
    const missing = baseRunner({ ...place, commit: () => "0".repeat(40), fingerprint: () => "f1" });

    expect((await unreadable(["DAT-6"])).get("DAT-6")).toEqual({ kind: "failed", reason: "the base commit could not be read (git merge-base failed)" });
    expect((await missing(["DAT-6"])).get("DAT-6")).toEqual({ kind: "failed", reason: expect.stringContaining("the copy of the base commit could not be checked (git read-tree failed") });
    // Nothing is left behind, and nothing is kept.
    expect(readdirSync(place.stateDir)).toEqual([]);
  });

  test("started early, it answers each later ask from that run, and runs after it only what that run did not cover", async () => {
    const asked: string[][] = [];
    const runner = async (checks: readonly string[], files?: AskedFiles) => (asked.push([...checks, ...(files === undefined ? [] : [...files.keys()].map((check) => `files of ${check}`))]), new Map(checks.map((check): [string, AtBase] => [check, { kind: "ran", findings: [] }])));

    const early = startedEarly(runner, ["DAT-6", "SIM-1"]);
    expect(asked).toEqual([["DAT-6", "SIM-1"]]);

    expect([...(await early.runner(["SIM-1", "TST-9"], new Map([["TST-9", ["src/a.ts"]]]))).keys()]).toEqual(["SIM-1", "TST-9"]);
    // What it runs after is told the files the sorter asks about.
    expect(asked).toEqual([["DAT-6", "SIM-1"], ["TST-9", "files of TST-9"]]);
    await early.finish();

    // A run started early that crashed answers nothing: the checks asked run again.
    const crashed = startedEarly(async (checks) => (checks.length === 2 ? Promise.reject(new Error("boom")) : runner(checks)), ["DAT-6", "SIM-1"]);
    expect([...(await crashed.runner(["DAT-6"])).keys()]).toEqual(["DAT-6"]);
  });
});

describe("what the run on the base commit shows while it runs", () => {
  /** A run whose events are read as pi's status line reads them: the lines it shows, and null where it is cleared. */
  function shown(place: ReturnType<typeof repo>, fingerprint = "f1", commit = place.commit) {
    const lines: (string | null)[] = [];
    const status = baseRunStatus(() => 0);
    const tell = (event: BaseRunEvent) => {
      const change = status.apply(event);
      if (change.kind !== "same") lines.push(change.kind === "show" ? change.line : null);
    };
    return { lines, run: baseRunner({ ...place, commit: () => commit, fingerprint: () => fingerprint, tell }) };
  }

  test("each phase with its number, the step running in it, then a clear line; nothing when every check is answered from the file", async () => {
    const place = repo();
    write(place.base, ".zita/checks.json", JSON.stringify({ checks: { "DAT-6": { status: "applied" }, "DES-20": { status: "applied" } } }));
    const first = shown(place);

    await first.run(["DAT-6", "DES-20"]);

    const why = `zita: first check of base ${place.commit.slice(0, 7)}, may take minutes`;
    expect(first.lines).toEqual([
      `${why} · step 1/3: the copy of the base commit · 0 s`,
      `${why} · step 2/3: the git and tool checks · 0 s`,
      `${why} · step 2/3: DES-20 Names that say what it does · 0 s`,
      `${why} · step 2/3: the git and tool checks · 0 s`,
      `${why} · step 3/3: the rules · 0 s`,
      null,
    ]);

    const again = shown(place);
    await again.run(["DAT-6", "DES-20"]);
    expect(again.lines).toEqual([]);
  });

  test("waits for a free run slot on the host before its process starts, and says its place in the queue", async () => {
    vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
    try {
      write(process.env["ZITA_HOME"]!, "host.json", JSON.stringify({ runSlots: 1 }));
      const place = repo();
      const held = await takeRunSlot(() => undefined);
      const queued = shown(place);

      const answered = queued.run(["DAT-6"]);
      const line = `zita: base run of base ${place.commit.slice(0, 7)} waiting for a free run slot on this machine, position 1 in the queue · 0 s`;
      await vi.waitFor(() => expect(queued.lines).toEqual([line]));
      await new Promise((resolve) => setTimeout(resolve, 500));
      // Still waiting: no copy was made, no step began.
      expect(queued.lines).toEqual([line]);
      expect(readdirSync(place.stateDir).filter((name) => name.startsWith("base-tree-"))).toEqual([]);

      await held.release();
      expect((await answered).get("DAT-6")).toMatchObject({ kind: "ran" });
      expect(queued.lines[1]).toBe(`zita: first check of base ${place.commit.slice(0, 7)}, may take minutes · step 1/2: the copy of the base commit · 0 s`);
      expect(queued.lines.at(-1)).toBeNull();
      // The run gave its slot back.
      await (await takeRunSlot(() => undefined)).release();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("says when the checks' definitions changed since the base commit was checked", async () => {
    const place = repo();
    await shown(place, "f1").run(["DAT-6"]);
    const changed = shown(place, "f2");

    await changed.run(["DAT-6"]);

    expect(changed.lines[0]).toBe(`zita: checks changed, rechecking base ${place.commit.slice(0, 7)}, may take minutes · step 1/2: the copy of the base commit · 0 s`);
    expect(changed.lines.at(-1)).toBeNull();
  });

  test("is cleared when the run fails", async () => {
    const place = repo();
    const failed = shown(place, "f1", "0".repeat(40));

    expect((await failed.run(["DAT-6"])).get("DAT-6")).toMatchObject({ kind: "failed" });

    expect(failed.lines).toEqual(["zita: first check of base 0000000, may take minutes · step 1/2: the copy of the base commit · 0 s", null]);
  });

  test("a long step's name is cut so the line stays short; the step's number is never cut", () => {
    const status = baseRunStatus(() => 0);
    status.apply({ kind: "begun", commit: "abcdef0123", why: "first", phases: ["the copy of the base commit", "the git and tool checks"] });
    status.apply({ kind: "phase", phase: "the git and tool checks" });

    const change = status.apply({ kind: "step", event: { kind: "started", step: `the test command of ${"a".repeat(80)}` } });

    const line = change.kind === "show" ? change.line : "";
    expect(line).toHaveLength(MAX_STATUS_LENGTH);
    expect(line).toMatch(/^zita: first check of base abcdef0, may take minutes · step 2\/2: the test command of a+… · 0 s$/);
    // A step still running past a minute leaves the line as it is.
    expect(status.apply({ kind: "step", event: { kind: "running", step: `the test command of ${"a".repeat(80)}`, ms: 60_000 } })).toEqual({ kind: "same" });
  });

  test("outside pi, each event is a line as `zita baseline` prints it, the once-a-minute line included; a phase or the end prints nothing", () => {
    expect(describeBaseRunEvent("zita check", { kind: "begun", commit: "abcdef0123", why: "changed", phases: [] })).toBe("zita check: checks changed, rechecking base abcdef0, may take minutes");
    expect(describeBaseRunEvent("zita check", { kind: "step", event: { kind: "running", step: "the rules", ms: 125_000 } })).toBe("zita check: still running the rules, 2 min");
    expect(describeBaseRunEvent("zita check", { kind: "waiting", commit: "abcdef0123" })).toBe("zita check: waiting for another session's base run of base abcdef0");
    expect(describeBaseRunEvent("zita check", { kind: "queued", commit: "abcdef0123", position: 2 })).toBe(
      "zita check: base run of base abcdef0 waiting for a free run slot on this machine, position 2 in the queue",
    );
    expect(describeBaseRunEvent("zita check", { kind: "phase", phase: "the rules" })).toBeNull();
    expect(describeBaseRunEvent("zita check", { kind: "ended" })).toBeNull();
  });

  test("on a fake clock, the time moves on once a second while a step runs or the session waits, the step's name is cut before it, and the clock stops with the run", async () => {
    vi.useFakeTimers();
    try {
      const lines: (string | undefined)[] = [];
      const tell = showBaseRun((line) => lines.push(line));
      const why = "zita: first check of base abcdef0, may take minutes";

      tell({ kind: "waiting", commit: "abcdef0123" });
      await vi.advanceTimersByTimeAsync(2000);
      tell({ kind: "ended" });
      tell({ kind: "begun", commit: "abcdef0123", why: "first", phases: ["the copy of the base commit", "the code scans"] });
      tell({ kind: "phase", phase: "the code scans" });
      await vi.advanceTimersByTimeAsync(61_000);
      tell({ kind: "step", event: { kind: "started", step: "the code scans" } });
      await vi.advanceTimersByTimeAsync(1000);
      tell({ kind: "ended" });
      const count = lines.length;
      await vi.advanceTimersByTimeAsync(5000);

      expect(lines.slice(0, 4)).toEqual([
        "zita: waiting for another session's base run of base abcdef0 · 0 s",
        "zita: waiting for another session's base run of base abcdef0 · 1 s",
        "zita: waiting for another session's base run of base abcdef0 · 2 s",
        undefined,
      ]);
      expect(lines.slice(4, 6)).toEqual([`${why} · step 2/2: the code scans · 0 s`, `${why} · step 2/2: the code scans · 1 s`]);
      expect(lines.slice(-4)).toEqual([`${why} · step 2/2: the code scans · 1 min 1 s`, `${why} · step 2/2: the code scans · 0 s`, `${why} · step 2/2: the code scans · 1 s`, undefined]);
      // The clock stopped with the run: nothing moves on after.
      expect(lines).toHaveLength(count);

      // A long name is cut, never the time.
      let at = 0;
      const long = baseRunStatus(() => at);
      long.apply({ kind: "begun", commit: "abcdef0123", why: "first", phases: ["the copy of the base commit"] });
      long.apply({ kind: "phase", phase: "the copy of the base commit" });
      long.apply({ kind: "step", event: { kind: "started", step: `the test command of ${"a".repeat(80)}` } });
      at = 3_723_000;
      const change = long.tick();
      const line = change.kind === "show" ? change.line : "";
      expect(line).toHaveLength(MAX_STATUS_LENGTH);
      expect(line).toMatch(/· step 1\/1: the test command of a+… · 62 min 3 s$/);
    } finally {
      vi.useRealTimers();
    }
  });

  test("the copy's own plan replaces the one foretold from the working tree: a type command whose program the copy lacks is not counted", () => {
    const status = baseRunStatus(() => 0);
    status.apply({ kind: "begun", commit: "abcdef0123", why: "first", phases: ["the copy of the base commit", "the rules", "the type check"] });
    expect(status.apply({ kind: "phase", phase: "the copy of the base commit" })).toEqual({ kind: "show", line: "zita: first check of base abcdef0, may take minutes · step 1/3: the copy of the base commit · 0 s" });

    expect(status.apply({ kind: "planned", phases: ["the copy of the base commit", "the rules"] })).toEqual({
      kind: "show",
      line: "zita: first check of base abcdef0, may take minutes · step 1/2: the copy of the base commit · 0 s",
    });
    expect(status.apply({ kind: "phase", phase: "the rules" })).toEqual({ kind: "show", line: "zita: first check of base abcdef0, may take minutes · step 2/2: the rules · 0 s" });
    expect(status.apply({ kind: "ended" })).toEqual({ kind: "clear" });
  });
});

describe("a copy of the base commit", () => {
  test("holds that commit's files and the folders the working tree's stack lists as installed, linked; a folder it does not list is not there", async () => {
    const place = repo();
    write(place.base, ".gitignore", "node_modules\n.venv\nvendor\n");
    git(place.gitRoot, "add", "-A");
    git(place.gitRoot, "commit", "-qm", "ignore");
    const commit = git(place.gitRoot, "rev-parse", "HEAD");
    // Written since the base commit, and not committed: the copy reads the .zita/ of the working tree.
    write(place.base, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { installed: ["node_modules", ".venv"] } } }));
    write(place.base, "node_modules/left-pad/index.js", "module.exports = 1;\n");
    write(place.base, ".venv/lib/site/pytest.py", "run = 1\n");
    write(place.base, "vendor/tool.js", "run();\n");
    write(place.base, "src/orders.ts", "changed since\n");

    await withBaseTree(place, commit, (copy) => {
      expect(readFileSync(join(copy.gitRoot, "src/orders.ts"), "utf8")).toBe("export const a = input as Order;\n");
      expect(readFileSync(join(copy.gitRoot, "node_modules/left-pad/index.js"), "utf8")).toBe("module.exports = 1;\n");
      expect(readFileSync(join(copy.gitRoot, ".venv/lib/site/pytest.py"), "utf8")).toBe("run = 1\n");
      expect(existsSync(join(copy.gitRoot, "vendor"))).toBe(false);
      expect(existsSync(join(copy.zitaDir, "rules/casts.yml"))).toBe(true);
      return Promise.resolve();
    });
  });

  test.each(["", "app"])("holds the files a tool made that no commit holds, when no check reads them: a generated file the code imports (.zita/ in '%s')", async (inside) => {
    const place = repo(inside);
    write(place.base, ".gitignore", "src/api/schema.ts\nsrc/secrets.ts\n");
    git(place.gitRoot, "add", "-A");
    git(place.gitRoot, "commit", "-qm", "ignore");
    write(place.base, ".zita/roles.json", JSON.stringify({ projects: [], unread: ["src/api/schema.ts", "src/orders.ts"] }));
    write(place.base, "src/api/schema.ts", "export interface Order {}\n");
    // Ignored, and read by the checks: not a made file, it stays out.
    write(place.base, "src/secrets.ts", "export const key = 1;\n");
    write(place.base, "src/orders.ts", "changed since\n");

    await withBaseTree(place, git(place.gitRoot, "rev-parse", "HEAD"), (copy) => {
      expect(readFileSync(join(copy.gitRoot, inside, "src/api/schema.ts"), "utf8")).toBe("export interface Order {}\n");
      expect(existsSync(join(copy.gitRoot, inside, "src/secrets.ts"))).toBe(false);
      // A file the commit holds stays as the commit has it.
      expect(readFileSync(join(copy.gitRoot, inside, "src/orders.ts"), "utf8")).toBe("export const a = input as Order;\n");
      return Promise.resolve();
    });
  });

  test("with no installed folder listed, none is linked: nothing is found by its name", async () => {
    const place = repo();
    write(place.base, "package.json", '{"name":"app"}');
    git(place.gitRoot, "add", "-A");
    git(place.gitRoot, "commit", "-qm", "manifest");
    write(place.base, "node_modules/left-pad/index.js", "module.exports = 1;\n");

    await withBaseTree(place, git(place.gitRoot, "rev-parse", "HEAD"), (copy) => {
      expect(existsSync(join(copy.gitRoot, "node_modules"))).toBe(false);
      return Promise.resolve();
    });
  });
});

describe("a tool in an installed folder that is not node_modules", () => {
  /** A project whose tests run with a program in `.venv/`, a folder git ignores: it reports one failed test. */
  function venvRepo(installed: string[] | undefined) {
    const place = repo();
    write(place.base, ".gitignore", ".venv\n");
    git(place.gitRoot, "add", "-A");
    git(place.gitRoot, "commit", "-qm", "ignore");
    write(place.base, ".zita/checks.json", JSON.stringify({ checks: { "BLD-2": { status: "applied" } } }));
    write(place.base, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { language: "python", tests: { command: [".venv/bin/run-tests", "{junit}"] }, installed } } }));
    const report = '<testsuites><testsuite name="s"><testcase classname="tests.test_orders" name="test_total" time="0.001"><failure message="assert 1 == 2">x</failure></testcase></testsuite></testsuites>';
    chmodSync(write(place.base, ".venv/bin/run-tests", `#!/bin/sh\nprintf '%s' '${report}' > "$1"\n`), 0o755);
    return { ...place, commit: git(place.gitRoot, "rev-parse", "HEAD") };
  }

  test("runs on the base commit once the stack lists the folder: the tests of a project whose runner sits in a virtual environment", async () => {
    const place = venvRepo([".venv"]);

    const answers = await baseRunner({ ...place, commit: () => place.commit, fingerprint: () => "f1" })(["BLD-2"]);

    expect(answers.get("BLD-2")).toMatchObject({ kind: "ran", findings: [{ file: "", count: 1 }] });
  });

  test("a check that reads the tests runs there only the tests of the files the sorter asks about, and is kept for those files only", async () => {
    const place = venvRepo([".venv"]);
    const log = join(makeDir("zita-log-"), "calls");
    const report = '<testsuites><testsuite name="s"><testcase classname="tests.test_orders" name="test_total" time="0.001"/></testsuite></testsuites>';
    chmodSync(write(place.base, ".venv/bin/run-tests", `#!/bin/sh\nprintf '%s' '${report}' > "$1"\nshift\necho "$*" >> '${log}'\n`), 0o755);
    const tests = { command: [".venv/bin/run-tests", "{junit}"], related: [".venv/bin/run-tests", "{junit}", "{changed}"] };
    write(place.base, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { language: "python", tests, installed: [".venv"] } } }));
    const run = baseRunner({ ...place, commit: () => place.commit, fingerprint: () => "f1" });
    const calls = () => readFileSync(log, "utf8").trim().split("\n");

    expect((await run(["BLD-2"], new Map([["BLD-2", ["tests/test_orders.py"]]]))).get("BLD-2")).toEqual({ kind: "ran", findings: [] });
    expect(calls()).toEqual(["tests/test_orders.py"]);
    // The same files: answered from the file. Other files: run again, for them.
    await run(["BLD-2"], new Map([["BLD-2", ["tests/test_orders.py"]]]));
    expect(calls()).toEqual(["tests/test_orders.py"]);
    await run(["BLD-2"], new Map([["BLD-2", ["tests/test_other.py"]]]));
    expect(calls()).toEqual(["tests/test_orders.py", "tests/test_other.py"]);
    // A finding on no file: every test runs.
    await run(["BLD-2"], new Map([["BLD-2", [""]]]));
    expect(calls()).toHaveLength(3);
    expect(calls()[2]!.split(" ")).toContain("src/orders.ts");
  });

  test("is not in the copy while the folder is not listed: the check could not run there, and says which program is missing", async () => {
    const place = venvRepo(undefined);

    const answers = await baseRunner({ ...place, commit: () => place.commit, fingerprint: () => "f1" })(["BLD-2"]);

    expect(answers.get("BLD-2")).toEqual({ kind: "failed", reason: expect.stringContaining("the test command of app: its program .venv/bin/run-tests is not found at ") });
  });
});
