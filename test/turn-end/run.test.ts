import { execFileSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import { named } from "../../src/turn-end/findings.ts";
import { baseCommit, defaultBranch, gitRepo } from "../../src/turn-end/git-repo.ts";
import { fingerprintOf, isRepeat } from "../../src/turn-end/repeat.ts";
import { checksOf, GIT_CHECKS, runChecks, STAGES, TURN_END_CHECKS } from "../../src/turn-end/run.ts";
import { parseStack } from "../../src/stack.ts";
import { fakeTools } from "./fake-tools.ts";
import { makeRepo, write } from "../helpers.ts";
import { fakeRepo, mapOf, pigenMap } from "./fake-repo.ts";

const ALL = TURN_END_CHECKS.map((check) => check.id);

describe("where each check runs", () => {
  test("the tests at turn end and push; TST-1 and the history gates at turn end and push; the secrets scan at turn end and commit; the slow gates at push; every other check at every stage", () => {
    const every = ["turn-end", "commit", "push"];
    const stagesOf = (id: string) => STAGES.filter((stage) => checksOf(stage).some((check) => check.id === id));
    expect(Object.fromEntries(ALL.map((id) => [id, stagesOf(id)]))).toEqual({
      ...Object.fromEntries(["CTX-1", "DES-20", "FEA-10", "FEA-2", "FEA-3", "FEA-8", "FEA-9", "PRD-18", "SIM-4", "TST-10", "TST-6", "TST-9"].map((id) => [id, every])),
      ...Object.fromEntries(["SIM-1", "FEA-1", "FEA-6", "ARC-1", "FEA-7", "SIM-5", "PRD-17"].map((id) => [id, every])),
      ...Object.fromEntries(["BLD-2", "TST-8", "TST-19"].map((id) => [id, ["turn-end", "push"]])),
      "PRD-13": ["turn-end", "commit"],
      ...Object.fromEntries(["TST-1", "FEA-5", "DES-15", "DES-22", "DES-23"].map((id) => [id, ["turn-end", "push"]])),
      ...Object.fromEntries(["FEA-4", "TST-21", "TST-7", "DES-1"].map((id) => [id, ["push"]])),
    });
  });
});

describe("running the checks", () => {
  test("runs only the checks whose ID is applied, and stamps each finding with its ID", async () => {
    const repo = fakeRepo({ head: { "apps/web/src/common/utils.ts": "x" } });

    const run = await runChecks(repo, fakeTools({ roles: pigenMap(), applied: ["DES-20", "FEA-3"] }));

    expect(run.ran).toEqual(["DES-20", "FEA-3"]);
    expect(run.findings).toMatchObject([{ check: "DES-20", file: "apps/web/src/common/utils.ts" }]);
  });

  test("leaves off a check that needs a role no project maps", async () => {
    const repo = fakeRepo({ head: { "src/a.ts": "export function a() {}" } });
    const map = mapOf([{ name: "app", root: ".", roles: { domain: { include: ["src/**"] } } }]);

    // The repo says it has no lockfile and its project lists no manifest: the checks that read those run.
    const stack = parseStack(JSON.stringify({ version: 1, projects: { app: { manifests: [] } }, files: { lockfiles: [] } }), map);
    const run = await runChecks(repo, fakeTools({ roles: map, stack, applied: ALL }), GIT_CHECKS);

    expect(run.roleNotMapped).toEqual(["FEA-10", "FEA-2", "FEA-3", "FEA-9", "TST-10", "TST-6", "TST-9"]);
    expect(run.ran).toEqual(["CTX-1", "DES-20", "FEA-8", "PRD-18", "SIM-4"]);
  });

  test("leaves off, with the reason, a check whose tool is missing", async () => {
    const repo = fakeRepo({ head: { "src/a.ts": "export function a() {}" } });
    const tools = fakeTools({ roles: pigenMap(), applied: ALL });

    const run = await runChecks(repo, tools, TURN_END_CHECKS.filter((check) => ["PRD-13", "PRD-17", "BLD-2", "TST-8"].includes(check.id)));

    expect(run.ran).toEqual([]);
    expect(run.unavailable.map((off) => off.check)).toEqual(["BLD-2", "TST-8", "PRD-13", "PRD-17"]);
    expect(run.unavailable.find((off) => off.check === "PRD-13")!.reason).toBe(
      "gitleaks is not on this machine. Install: brew install gitleaks (or https://github.com/gitleaks/gitleaks#installing)",
    );
    expect(run.unavailable.find((off) => off.check === "BLD-2")!.reason).toMatch(/^not set in \.zita\/stack\.json: projects\.<project>\.tests/);
    expect(tools.calls).toEqual([]);
  });

  test("the checks that start a process start first; the git checks, which hold the thread, after; the findings come back in the checks' order", async () => {
    const repo = fakeRepo({ head: { "apps/web/src/common/utils.ts": "x" } });
    const steps: string[] = [];
    const tools = { ...fakeTools({ roles: pigenMap(), applied: ALL }), progress: { step: <T>(name: string, work: () => Promise<T>) => (steps.push(name), work()) } };
    const processCheck = { id: "SIM-1", roles: [], run: async () => [{ subject: named("dead"), message: "dead code" }] };
    const desTwenty = GIT_CHECKS.find((check) => check.id === "DES-20")!;

    const run = await runChecks(repo, tools, [desTwenty, processCheck], () => steps.push("started"));

    expect(steps).toEqual(["SIM-1 No dead code", "started", "DES-20 Names that say what it does"]);
    expect(run.ran).toEqual(["DES-20", "SIM-1"]);
    expect(run.findings.map((finding) => finding.check)).toEqual(["DES-20", "SIM-1"]);
  });

  test("a check whose process is still running lets the git checks start after the head start", async () => {
    const repo = fakeRepo({ head: { "apps/web/src/common/utils.ts": "x" } });
    const steps: string[] = [];
    const tools = { ...fakeTools({ roles: pigenMap(), applied: ALL }), progress: { step: <T>(name: string, work: () => Promise<T>) => (steps.push(name), work()) } };
    const { promise: processDone, resolve: endProcess } = Promise.withResolvers<void>();
    const processCheck = { id: "SIM-1", roles: [], run: async () => (await processDone, []) };
    const desTwenty = GIT_CHECKS.find((check) => check.id === "DES-20")!;
    const { promise: processesStarted, resolve: tellStarted } = Promise.withResolvers<void>();

    const running = runChecks(repo, tools, [desTwenty, processCheck], tellStarted);
    await processesStarted;
    endProcess();
    const run = await running;

    expect(steps).toEqual(["SIM-1 No dead code", "DES-20 Names that say what it does"]);
    expect(run.findings.map((finding) => finding.check)).toEqual(["DES-20"]);
  });

  test("a check that crashes is a blocking finding that says it did not run", async () => {
    const repo = fakeRepo({ head: { "a.ts": "x" } });
    const crashing = { id: "SIM-4", roles: [], run: () => { throw new Error("boom"); } };

    const run = await runChecks(repo, fakeTools({ roles: pigenMap(), applied: ALL }), [crashing]);

    expect(run.findings).toEqual([{ check: "SIM-4", blocking: true, subject: named("the check itself failed, so it did not run"), message: "the check itself failed, so it did not run: boom" }]);
  });
});

describe("a turn-end run that repeats the one before", () => {
  const CLOCK = "apps/web/src/common/clock.ts";
  const runOn = (content: string, sendsBack: string[]) => ({
    change: fingerprintOf(fakeRepo({ base: { [CLOCK]: "export const a = 1;" }, head: { [CLOCK]: content } })),
    sendsBack,
  });

  test("is a repeat when nothing was changed and no blocking finding is new", () => {
    const last = runOn("export const a = 2;", ["TST-9 · x", "DES-20 · y"]);

    expect(isRepeat(last, runOn("export const a = 2;", ["TST-9 · x"]))).toBe(true);
    expect(isRepeat(last, runOn("export const a = 2;", ["DES-20 · y", "TST-9 · x"]))).toBe(true);
  });

  test("is not a repeat once a file was edited, even with the same findings", () => {
    expect(isRepeat(runOn("export const a = 2;", ["TST-9 · x"]), runOn("export const a = 3;", ["TST-9 · x"]))).toBe(false);
  });

  test("is not a repeat when a blocking finding was not raised before", () => {
    expect(isRepeat(runOn("export const a = 2;", ["TST-9 · x"]), runOn("export const a = 2;", ["TST-9 · x", "FEA-8 · z"]))).toBe(false);
  });

  test("is not a repeat on the first run", () => {
    expect(isRepeat(null, runOn("export const a = 2;", ["TST-9 · x"]))).toBe(false);
  });
});

describe("the change read from git", () => {
  const gitIn = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const commitAll = (root: string, message: string) => {
    gitIn(root, "add", "-A");
    gitIn(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
  };

  test("is the working tree against where the branch left the default branch the remote names", () => {
    const root = makeRepo();
    write(root, "app/src/kept.ts", "a\nb\n");
    write(root, "app/src/gone.ts", "x\n");
    write(root, "outside.ts", "o\n");
    commitAll(root, "base");
    // The remote's default branch is called trunk: the name comes from the repo.
    gitIn(root, "update-ref", "refs/remotes/origin/trunk", "HEAD");
    gitIn(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    gitIn(root, "remote", "add", "origin", "https://example.invalid/repo.git");
    const base = gitIn(root, "rev-parse", "HEAD");
    gitIn(root, "checkout", "-q", "-b", "work");
    write(root, "app/src/kept.ts", "a\nc\n");
    commitAll(root, "committed on the branch");
    gitIn(root, "rm", "-q", "app/src/gone.ts");
    write(root, "app/src/new.ts", "n1\nn2\n");
    write(root, "app/.zita/zita.json", "{}");
    write(root, "outside.ts", "changed\n");

    expect(defaultBranch(root)).toBe("origin/trunk");
    expect(baseCommit(root)).toBe(base);
    const repo = gitRepo(root, `${root}/app`);
    expect(repo.changedFiles).toEqual([
      { path: "src/gone.ts", kind: "deleted", added: 0, deleted: 1 },
      { path: "src/kept.ts", kind: "modified", added: 1, deleted: 1 },
      { path: "src/new.ts", kind: "added", added: 2, deleted: 0 },
    ]);
    expect(repo.files.toSorted()).toEqual(["src/kept.ts", "src/new.ts"]);
    expect(repo.filesAtBase.toSorted()).toEqual(["src/gone.ts", "src/kept.ts"]);
    expect(repo.addedLines).toContainEqual({ path: "src/kept.ts", line: 2, text: "c" });
    expect(repo.removedLines).toEqual([
      { path: "src/gone.ts", line: 1, text: "x" },
      { path: "src/kept.ts", line: 2, text: "b" },
    ]);
    expect(repo.readAtBase("src/kept.ts")).toBe("a\nb\n");
    expect(repo.read("src/new.ts")).toBe("n1\nn2\n");
  });

  test("with no remote, is the working tree against HEAD on the default branch; with no commit, every file is new", () => {
    const root = makeRepo();
    write(root, "a.ts", "1\n");
    expect(gitRepo(root, root).changedFiles).toEqual([{ path: "a.ts", kind: "added", added: 1, deleted: 0 }]);
    commitAll(root, "first");
    write(root, "a.ts", "2\n");
    expect(gitRepo(root, root).changedFiles).toEqual([{ path: "a.ts", kind: "modified", added: 1, deleted: 1 }]);
  });
});
