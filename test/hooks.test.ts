/**
 * Command seam: zita no longer checks at commit or push. Its built command
 * has no `check` or `hooks install`, and `zita hooks uninstall` removes the
 * hooks an older zita installed, putting back the ones they kept, in
 * temporary repos where real `git commit` runs them.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { makeDir, write, writeRoles } from "./helpers.ts";
import { oldZitaHook } from "./old-hooks.ts";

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
const hook = (root: string, name: string) => join(root, ".git", "hooks", name);

/** A repo with zita on and `.zita/` committed. */
function zitaRepo(): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: { "DES-20": { status: "applied", blocking: true } } }));
  writeRoles(root);
  write(root, "src/clock.ts", "export const now = () => 0;\n");
  git(root, "add", ".");
  expect(git(root, "commit", "-qm", "start", "--no-verify").code).toBe(0);
  return root;
}

/** Puts in `root` the hooks an older zita installed: each calls `zita check commit|push` with the built command. */
function installOldHooks(root: string): void {
  for (const name of ["pre-commit", "pre-push"] as const) {
    writeFileSync(hook(root, name), oldZitaHook(name, CLI));
    chmodSync(hook(root, name), 0o755);
  }
}

function commit(root: string, path: string, content: string) {
  write(root, path, content);
  git(root, "add", path);
  return git(root, "commit", "-qm", `add ${path}`);
}

describe("the commands that are gone", () => {
  test("zita check commit and zita check push print the usage and exit 2, which names neither", () => {
    const root = zitaRepo();
    for (const stage of ["commit", "push"]) {
      const { code, stdout, stderr } = zita(root, "check", stage);
      expect(code).toBe(2);
      expect(stdout).toBe("");
      expect(stderr).toMatch(/^Usage: zita test-rules\n/);
      expect(stderr).not.toContain("zita check");
      expect(stderr).not.toContain("hooks install");
    }
  });

  test("zita hooks install prints the usage, installs nothing, and the usage offers only uninstall", () => {
    const root = zitaRepo();
    const { code, stderr } = zita(root, "hooks", "install");
    expect(code).toBe(2);
    expect(stderr).toContain("       zita hooks uninstall\n");
    expect(existsSync(hook(root, "pre-commit"))).toBe(false);
    expect(existsSync(hook(root, "pre-push"))).toBe(false);
  });
});

describe("an old zita hook", () => {
  test("refuses every commit once zita check is gone, until zita hooks uninstall removes it", () => {
    const root = zitaRepo();
    installOldHooks(root);
    expect(commit(root, "src/timer.ts", "export const t = 1;\n").code).not.toBe(0);

    const removed = zita(root, "hooks", "uninstall");

    expect(removed).toEqual({ code: 0, stdout: "pre-commit: removed zita's hook.\npre-push: removed zita's hook.\n", stderr: "" });
    expect(readdirSync(join(root, ".git", "hooks")).filter((name) => !name.endsWith(".sample"))).toEqual([]);
    expect(commit(root, "src/timer.ts", "export const t = 1;\n").code).toBe(0);
  });
});

describe("zita hooks uninstall", () => {
  test("puts back the hook an older zita kept beside its own, as it was, and git runs it again", () => {
    const root = zitaRepo();
    const ran = join(root, ".git", "ran");
    const original = `#!/bin/sh\necho "$0" >> '${ran}'\nexit 0\n`;
    installOldHooks(root);
    writeFileSync(`${hook(root, "pre-commit")}.before-zita`, original);
    chmodSync(`${hook(root, "pre-commit")}.before-zita`, 0o755);

    const removed = zita(root, "hooks", "uninstall");

    expect(removed.code).toBe(0);
    expect(removed.stdout).toBe("pre-commit: removed zita's hook and put back the hook that was there before.\npre-push: removed zita's hook.\n");
    expect(readFileSync(hook(root, "pre-commit"), "utf8")).toBe(original);
    expect(existsSync(`${hook(root, "pre-commit")}.before-zita`)).toBe(false);
    expect(commit(root, "src/timer.ts", "export const t = 1;\n").code).toBe(0);
    expect(readFileSync(ran, "utf8")).toContain("pre-commit");
  });

  test("leaves another tool's hook, and a kept hook beside it, as they are", () => {
    const root = zitaRepo();
    const other = "#!/bin/sh\nexit 0\n";
    writeFileSync(hook(root, "pre-push"), other);
    writeFileSync(`${hook(root, "pre-push")}.before-zita`, other);

    const { code, stdout } = zita(root, "hooks", "uninstall");

    expect(code).toBe(0);
    expect(stdout).toBe(
      `pre-commit: no zita hook installed.\npre-push: ${hook(root, "pre-push")} is not zita's; left as it is. ${hook(root, "pre-push")}.before-zita is left too.\n`,
    );
    expect(readFileSync(hook(root, "pre-push"), "utf8")).toBe(other);
    expect(existsSync(`${hook(root, "pre-push")}.before-zita`)).toBe(true);
  });

  test("works in a checkout with no .zita/, which no session opens", () => {
    const root = makeDir();
    git(root, "init", "-q");
    installOldHooks(root);

    expect(zita(root, "hooks", "uninstall").code).toBe(0);
    expect(existsSync(hook(root, "pre-commit"))).toBe(false);
  });

  test("touches no hooks folder outside the git folder", () => {
    const root = zitaRepo();
    git(root, "config", "core.hooksPath", "githooks");
    write(root, "githooks/pre-commit", "#!/bin/sh\n# zita-hook: pre-commit\nexit 0\n");

    const { code, stderr } = zita(root, "hooks", "uninstall");

    expect(code).toBe(1);
    expect(stderr).toContain("outside its git folder");
    expect(stderr).toContain("No hook removed.");
    expect(existsSync(join(root, "githooks", "pre-commit"))).toBe(true);
  });
});
