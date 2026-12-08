/**
 * Command seam: zita's built command installs git hooks in temporary repos,
 * and real `git commit` and `git push` run them.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { repoHome } from "../src/home.ts";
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

function hook(root: string, name: string): string {
  return join(root, ".git", "hooks", name);
}

/** A repo with zita on, DES-20 (vague file names) applied and blocking, and `.zita/` committed. */
function zitaRepo(checks: Record<string, unknown> = { "DES-20": { status: "applied", blocking: true } }): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks }));
  writeRoles(root);
  write(root, "src/clock.ts", "export const now = () => 0;\n");
  git(root, "add", ".");
  expect(git(root, "commit", "-qm", "start", "--no-verify").code).toBe(0);
  return root;
}

function commit(root: string, path: string, content: string) {
  write(root, path, content);
  git(root, "add", path);
  return git(root, "commit", "-qm", `add ${path}`);
}

/** The checkout's findings log, as text and line by line. */
const logFile = (root: string) => readFileSync(join(repoHome(root, env), FINDINGS_LOG), "utf8");
const logOf = (root: string) => logFile(root).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);

describe("zita hooks install", () => {
  test("puts both hooks in the git folder, calling zita by its full path, and changes no tracked file", () => {
    const root = zitaRepo();
    const before = git(root, "ls-files", "-s").stdout;

    const { code, stdout } = zita(root, "hooks", "install");

    expect(code).toBe(0);
    expect(stdout).toContain(`pre-commit: installed at ${hook(root, "pre-commit")}, runs \`zita check commit\`.`);
    expect(stdout).toContain(`pre-push: installed at ${hook(root, "pre-push")}, runs \`zita check push\`.`);
    expect(readFileSync(hook(root, "pre-commit"), "utf8")).toContain(`cli='${CLI}'`);
    expect(readFileSync(hook(root, "pre-push"), "utf8")).toContain(`node='${process.execPath}'`);
    expect(git(root, "status", "--porcelain").stdout).toBe("");
    expect(git(root, "ls-files", "-s").stdout).toBe(before);
  });

  test("installs nothing in a repo with no .zita/", () => {
    const root = makeDir();
    git(root, "init", "-q");

    const { code, stderr } = zita(root, "hooks", "install");

    expect(code).toBe(1);
    expect(stderr).toContain("zita is off: no .zita/ directory");
    expect(existsSync(hook(root, "pre-commit"))).toBe(false);
  });

  test("refuses a hooks folder outside the git folder", () => {
    const root = zitaRepo();
    git(root, "config", "core.hooksPath", "githooks");

    const { code, stderr } = zita(root, "hooks", "install");

    expect(code).toBe(1);
    expect(stderr).toContain("outside its git folder");
    expect(existsSync(join(root, "githooks"))).toBe(false);
  });
});

describe("a commit made outside pi", () => {
  test("is stopped by a blocking finding, which is printed with how to fix it", () => {
    const root = zitaRepo();
    zita(root, "hooks", "install");

    const { code, stderr } = commit(root, "src/utils.ts", "export const x = 1;\n");

    expect(code).not.toBe(0);
    expect(stderr).toContain("zita stopped the commit: the checks found 1 blocking problem.");
    expect(stderr).toContain("- DES-20 · a file with this name collects unrelated functions");
    expect(stderr).toContain("(src/utils.ts) → deep-modules › Names that explain");
    expect(stderr).toContain("How to fix them:");
    expect(stderr).toContain("stage the fix and commit again");
    expect(git(root, "log", "--format=%s").stdout).toBe("start\n");

    const log = logOf(root);
    expect(log[0]).toMatchObject({ type: "run", stage: "commit", outcome: "blocked", ran: ["DES-20"] });
    expect(log[1]).toMatchObject({ type: "finding", stage: "commit", check: "DES-20", blocking: true });
  });

  test("goes through when the checks find nothing blocking", () => {
    const root = zitaRepo();
    zita(root, "hooks", "install");

    expect(commit(root, "src/timer.ts", "export const t = 1;\n").code).toBe(0);
    expect(git(root, "log", "-1", "--format=%s").stdout).toBe("add src/timer.ts\n");
  });

  test("goes through when the repo makes the check non-blocking, and shows the finding as a note", () => {
    const root = zitaRepo({ "DES-20": { status: "applied", blocking: false } });
    zita(root, "hooks", "install");

    // git shows what a hook prints on its error output.
    const { code, stderr } = commit(root, "src/utils.ts", "export const x = 1;\n");

    expect(code).toBe(0);
    expect(stderr).toContain("zita: the commit checks passed, with 1 note:");
  });

  test("is not checked in a checkout with no .zita/", () => {
    const root = zitaRepo();
    zita(root, "hooks", "install");
    git(root, "rm", "-rq", ".zita");

    expect(commit(root, "src/utils.ts", "export const x = 1;\n").code).toBe(0);
  });
});

describe("where each line of the findings log comes from", () => {
  const head = (root: string) => git(root, "rev-parse", "HEAD").stdout.trim();

  test("a commit on a branch logs its branch, commit, base, repo and developer, with no credential from the remote, and repo.json names the repo", () => {
    const root = zitaRepo();
    const base = head(root);
    git(root, "config", "user.name", "Ada Lovelace");
    git(root, "config", "user.email", "ada@example.com");
    git(root, "remote", "add", "origin", "https://x-access-token:s3cret@example.com/team/app.git");
    git(root, "checkout", "-qb", "feature/login");
    zita(root, "hooks", "install");
    expect(commit(root, "src/timer.ts", "export const t = 1;\n").code).toBe(0);
    const second = head(root);

    expect(commit(root, "src/utils.ts", "export const x = 1;\n").code).not.toBe(0);

    const repo = { name: basename(root), url: "https://example.com/team/app.git" };
    const origin = { branch: "feature/login", commit: second, base, repo, developer: { name: "Ada Lovelace", email: "ada@example.com" } };
    const log = logOf(root);
    expect(log.at(-2)).toMatchObject({ type: "run", outcome: "blocked", ...origin });
    expect(log.at(-1)).toMatchObject({ type: "finding", check: "DES-20", ...origin });
    expect(log[0]).toMatchObject({ type: "run", outcome: "clean", branch: "feature/login", commit: base, base });
    expect(logFile(root)).not.toContain("s3cret");
    expect(JSON.parse(readFileSync(join(repoHome(root, env), "repo.json"), "utf8"))).toEqual({ ...repo, path: root });
  });

  test("a commit in a linked worktree names the main checkout's repo, and repo.json gives the worktree's own path", () => {
    const main = zitaRepo();
    zita(main, "hooks", "install");
    const worktree = join(makeDir("zita-worktrees-"), "task-1");
    expect(git(main, "worktree", "add", "-q", "-b", "task-1", worktree).code).toBe(0);

    expect(commit(worktree, "src/utils.ts", "export const x = 1;\n").code).not.toBe(0);

    const repo = { name: basename(main), url: null };
    for (const line of logOf(worktree)) expect(line).toMatchObject({ branch: "task-1", repo });
    expect(JSON.parse(readFileSync(join(repoHome(worktree, env), "repo.json"), "utf8"))).toEqual({ ...repo, path: worktree });
  });

  test("a commit on a detached HEAD logs no branch, and a repo with no origin no URL", () => {
    const root = zitaRepo();
    git(root, "checkout", "-q", "--detach");
    zita(root, "hooks", "install");

    expect(commit(root, "src/utils.ts", "export const x = 1;\n").code).not.toBe(0);

    // The identity is the one git gives the checkout, here from the test's own git config.
    const origin = { branch: null, commit: head(root), base: head(root), repo: { name: basename(root), url: null }, developer: { name: "Test", email: "test@example.com" } };
    expect(logOf(root).map((line) => line["type"])).toEqual(["run", "finding"]);
    for (const line of logOf(root)) expect(line).toMatchObject(origin);
  });
});

describe("a push made outside pi", () => {
  test("is stopped by a blocking finding in the commits it carries", () => {
    const upstream = makeDir();
    git(upstream, "init", "-q", "--bare");
    const seed = zitaRepo();
    git(seed, "push", "-q", upstream, "HEAD:main");
    const root = makeDir();
    expect(git(root, "clone", "-q", upstream, ".").code).toBe(0);
    zita(root, "hooks", "install");
    write(root, "src/utils.ts", "export const x = 1;\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", "skip the commit check", "--no-verify");

    const { code, stderr } = git(root, "push", "-q", "origin", "HEAD:main");

    expect(code).not.toBe(0);
    expect(stderr).toContain("zita stopped the push: the checks found 1 blocking problem.");
    expect(stderr).toContain("commit the fix and push again");
    expect(git(upstream, "log", "--format=%s", "main").stdout).toBe("start\n");
  });
});

describe("a hook that was there before", () => {
  test("still runs first, with its input, and is put back as it was on uninstall", () => {
    const root = zitaRepo();
    const ran = join(root, ".git", "ran");
    const original = `#!/bin/sh\necho "$0 $*" >> '${ran}'\ncat >> '${ran}'\nexit 0\n`;
    for (const name of ["pre-commit", "pre-push"]) {
      writeFileSync(hook(root, name), original);
      chmodSync(hook(root, name), 0o755);
    }

    const installed = zita(root, "hooks", "install");
    expect(installed.stdout).toContain(`The hook that was there is kept at ${hook(root, "pre-commit")}.before-zita and runs first.`);

    // It runs, and zita's check still stops the commit after it.
    const blocked = commit(root, "src/utils.ts", "export const x = 1;\n");
    expect(blocked.code).not.toBe(0);
    expect(readFileSync(ran, "utf8")).toContain("pre-commit.before-zita");

    // pre-push gets the refs on its input, as git gives them.
    git(root, "reset", "-q", "HEAD", "src/utils.ts");
    git(root, "clean", "-fq");
    const upstream = makeDir();
    git(upstream, "init", "-q", "--bare");
    expect(git(root, "push", "-q", upstream, "HEAD:refs/heads/main").code).toBe(0);
    expect(readFileSync(ran, "utf8")).toMatch(/pre-push\.before-zita \S+ \S+\n\S+ [0-9a-f]+ refs\/heads\/main [0-9a-f]+\n/);

    const removed = zita(root, "hooks", "uninstall");
    expect(removed.code).toBe(0);
    expect(removed.stdout).toContain("pre-commit: removed zita's hook and put back the hook that was there before.");
    for (const name of ["pre-commit", "pre-push"]) expect(readFileSync(hook(root, name), "utf8")).toBe(original);
    expect(readdirSync(join(root, ".git", "hooks")).filter((file) => file.includes("before-zita"))).toEqual([]);
  });

  test("that fails stops the commit before zita runs", () => {
    const root = zitaRepo();
    writeFileSync(hook(root, "pre-commit"), "#!/bin/sh\necho 'kept hook says no' >&2\nexit 3\n");
    chmodSync(hook(root, "pre-commit"), 0o755);
    zita(root, "hooks", "install");

    const { code, stderr } = commit(root, "src/timer.ts", "export const t = 1;\n");

    expect(code).not.toBe(0);
    expect(stderr).toContain("kept hook says no");
    expect(stderr).not.toContain("zita stopped");
  });

  test("installing twice updates zita's hook without keeping it as one that was there, and uninstalling leaves no hook", () => {
    const root = zitaRepo();
    zita(root, "hooks", "install");
    expect(zita(root, "hooks", "install").stdout).toContain("pre-commit: updated at");
    expect(existsSync(`${hook(root, "pre-commit")}.before-zita`)).toBe(false);

    const removed = zita(root, "hooks", "uninstall");
    expect(removed.stdout).toContain("pre-commit: removed zita's hook.");
    expect(existsSync(hook(root, "pre-commit"))).toBe(false);
    expect(existsSync(hook(root, "pre-push"))).toBe(false);
  });
});

describe("zita check", () => {
  test("does nothing in a repo with no .zita/", () => {
    const root = makeDir();
    git(root, "init", "-q");
    write(root, "src/utils.ts", "x");

    expect(zita(root, "check", "commit")).toEqual({ code: 0, stdout: "", stderr: "" });
  });
});
