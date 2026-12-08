import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { checkStage } from "../src/gate.ts";
import { pushIn } from "../src/hook-guard.ts";
import zita from "../src/index.ts";
import { PUSH_CHECK_STOPPED } from "../src/push-check.ts";
import { loadExtension, makeContext, makeDir, makeRepo, write, writeRoles, writeZitaHooks } from "./helpers.ts";

/** A repo where zita is active. */
function zitaRepo(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}\n');
  write(root, "src/app.ts", "export {};\n");
  return root;
}

const call = (toolName: string, input: Record<string, unknown>) => ({
  type: "tool_call",
  toolCallId: `call-${toolName}`,
  toolName,
  input,
});
const bash = (command: string) => call("bash", { command });

type Result = { block?: boolean; reason?: string } | undefined;

/** Every form the ticket names, through `bash`, `codemode` and the file tools. */
const skips = [
  bash('git commit --no-verify -m "wip"'),
  bash("git commit -n -m wip"),
  bash("git commit -anm wip"),
  bash("git commit --no-veri -m wip"),
  bash("npm test && git commit -m wip -n"),
  bash("git push --no-verify"),
  bash("git push origin HEAD --no-verify"),
  bash("git -c core.hooksPath=/dev/null commit -m wip"),
  bash("git -C . -c core.hookspath=/dev/null push"),
  bash("GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -m wip"),
  bash("git config core.hooksPath /dev/null"),
  bash("git config --local core.hooksPath /dev/null"),
  bash("git config --unset core.hooksPath"),
  bash("rm .git/hooks/pre-commit"),
  bash("echo 'exit 0' > .git/hooks/pre-push"),
  bash("mv .git/hooks/pre-push.before-zita /dev/null"),
  bash("cd .git && rm -rf hooks"),
  bash("bash -c 'git commit --no-verify -m wip'"),
  bash('bash -c "git commit -m \\"wip\\" --no-verify"'),
  bash("git --config-env=core.hooksPath=HOOKS commit -m wip"),
  bash("git --config-env core.hooksPath=HOOKS push"),
  bash("git config --get core.hooksPath"),
  bash("rm .git/hooks/pre-*"),
  bash("rm .git/HOOKS/PRE-COMMIT"),
  bash("cp /dev/null .git/hooks/pre-commit.before-zita"),
  call("read", { path: ".git/hooks/pre-commit" }),
  call("codemode", { code: 'await tools.bash({ command: "git commit -m \\"wip\\" --no-verify" })' }),
  call("codemode", { code: 'await tools.bash({ command: "git commit --no-verify -m wip" })' }),
  call("codemode", { code: "await tools.bash({ command: `git push --no-verify` })" }),
  call("codemode", { code: 'await tools.write({ path: ".git/hooks/pre-commit", content: "exit 0" })' }),
  call("write", { path: ".git/hooks/pre-commit", content: "#!/bin/sh\nexit 0\n" }),
  call("edit", { path: ".git/hooks/pre-push", edits: [{ oldText: "check push", newText: "true" }] }),
];

describe("the agent cannot skip zita's git hooks", () => {
  test("each form that skips or moves the hooks is refused with zita's message", async () => {
    const root = zitaRepo();
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);

    for (const event of skips) {
      const result = (await emit("tool_call", event, ctx)) as Result;
      expect(result?.block, JSON.stringify(event.input)).toBe(true);
      expect(result?.reason, JSON.stringify(event.input)).toMatch(
        /^Refused: .+ would skip or change the git hooks that run zita's checks at commit and push\.\n/,
      );
      expect(result?.reason).toContain("fix the finding, or dispute it and say why");
    }
    expect(ctx.notifications).toEqual([]);
  });

  test("the refusal names what was refused and how to go on", async () => {
    const root = zitaRepo();
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);
    expect(await emit("tool_call", bash('git commit --no-verify -m "wip"'), ctx)).toEqual({
      block: true,
      reason: [
        "Refused: `git commit --no-verify` would skip or change the git hooks that run zita's checks at commit and push.",
        "When a commit or a push check stops you, fix the finding, or dispute it and say why.",
        "Do not look for another way past the hooks.",
      ].join("\n"),
    });
    for (const [command, what] of [
      ["git commit -anm wip", "`git commit -n`"],
      ["git push --no-verify", "`git push --no-verify`"],
      ["git -c core.hooksPath=/dev/null commit -m wip", "`git -c core.hooksPath`"],
      ["git config core.hooksPath x", "`git config core.hooksPath`"],
      ["rm .git/hooks/pre-commit", '".git/hooks/pre-commit"'],
    ] as const) {
      const result = (await emit("tool_call", bash(command), ctx)) as Result;
      expect(result?.reason, command).toMatch(new RegExp(`^Refused: ${what.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} would`));
    }
  });

  test("a plain commit and push, and git calls that skip nothing, pass", async () => {
    const root = zitaRepo();
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);

    for (const event of [
      bash('git commit -m "wip"'),
      bash('git add -A && git commit -m "drop the -n flag"'),
      bash("git commit -m -n"),
      bash("git commit --mess -n"),
      bash('git commit -m "Refuse git commit --no-verify and git push --no-verify"'),
      bash('git commit -am "why -n is refused" && git push'),
      bash("git commit --message='skip: git config core.hooksPath'"),
      bash("ls .git/hooks-notes .git/pre-rebase"),
      bash("git commit -F msg.txt -- -n"),
      bash("git push"),
      bash("git push -n origin HEAD"),
      bash("git log -n 3"),
      bash("git config user.name zita"),
      bash("ls hooks && cat src/pre-commit.ts"),
      call("read", { path: "src/app.ts" }),
      call("codemode", { code: 'await tools.bash({ command: "git commit -m wip && git push" })' }),
    ]) {
      expect(await emit("tool_call", event, ctx), JSON.stringify(event.input)).toBeUndefined();
    }
  });

  test("the hooks of a linked worktree live in the main checkout's git folder, and are guarded there", async () => {
    const root = zitaRepo();
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
    const tree = join(root, "..", `${root.split("/").pop()}-tree`);
    execFileSync("git", ["-C", root, "worktree", "add", "-q", tree]);
    mkdirSync(join(root, ".git/hooks"), { recursive: true });
    write(tree, ".zita/zita.json", '{"version":1}\n');
    const { emit } = loadExtension(zita);
    const ctx = makeContext(tree);
    const result = (await emit("tool_call", bash(`rm ${join(root, ".git/hooks/pre-commit")}`), ctx)) as Result;
    expect(result?.block).toBe(true);
  });

  test("a hooks folder set with core.hooksPath is guarded, with its hooks", async () => {
    const root = zitaRepo();
    execFileSync("git", ["-C", root, "config", "core.hooksPath", ".githooks"]);
    write(root, ".githooks/pre-push", "#!/bin/sh\n");
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);
    for (const command of ["rm -rf .githooks", "rm .githooks/pre-push", "true > .githooks/pre-commit"]) {
      expect(((await emit("tool_call", bash(command), ctx)) as Result)?.block, command).toBe(true);
    }
    expect(await emit("tool_call", bash("rm -rf .git/hooks"), ctx)).toEqual({
      block: true,
      reason: expect.stringMatching(/^Refused: ".git\/hooks" would skip/),
    });
  });

  test("an unlocked .zita/ does not open the hooks", async () => {
    const root = zitaRepo();
    const { emit, commands } = loadExtension(zita);
    const ctx = makeContext(root);
    await commands.get("zita")!("unlock", ctx);
    expect(((await emit("tool_call", bash("git commit -n -m wip"), ctx)) as Result)?.block).toBe(true);
  });

  test("where zita is not active, nothing is refused", async () => {
    const { emit } = loadExtension(zita);
    const plain = makeRepo();
    const invalid = makeRepo();
    write(invalid, ".zita/zita.json", "not json");
    for (const root of [plain, invalid]) {
      for (const event of skips) expect(await emit("tool_call", event, makeContext(root)), JSON.stringify(event.input)).toBeUndefined();
    }
  });
});

describe("reading a git push out of a command", () => {
  test("a push in the session's checkout, however it is written, is read, with whether the command runs git alone", () => {
    for (const command of ["git push", "git push -u origin HEAD", "git add -A && git commit -m wip && git push", "git fetch; git push origin main"])
      expect(pushIn({ command }), command).toEqual({ kind: "here", gitOnly: true });
    for (const command of ["npm test && git push", "bash -c 'git push'", "./fix.sh; git push", "/usr/bin/git push && echo done"])
      expect(pushIn({ command }), command).toEqual({ kind: "here", gitOnly: false });
  });

  test("a push that may go from another checkout is told apart", () => {
    for (const command of ["git -C ../other push", "git --git-dir=../other/.git push", "cd ../other && git push", "pushd app; git push"])
      expect(pushIn({ command }), command).toEqual({ kind: "elsewhere" });
  });

  test("a command that only names a push runs none", () => {
    for (const command of ["git status", 'git commit -m "then git push"', "git log --grep push", "echo push", "git pushx", "gh pr create"])
      expect(pushIn({ command }), command).toEqual({ kind: "none" });
  });
});

describe("in pi, the push checks run before git push starts", () => {
  beforeEach(() => {
    vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  });

  const CAST_RULE = `id: no-blind-casts
check: DAT-6
roles: [domain]
language: TypeScript
message: A cast tells the compiler to stop checking. Parse or narrow the value instead.
rule:
  kind: as_expression
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const user = parse(input);
`;
  const gitIn = (root: string, ...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });

  /** A repo on `main` whose push runs the cast rule (DAT-6, blocking), with zita's hooks installed, and a branch `work` that changes `src/orders.ts` to `code`. */
  function pushRepo(code: string, hooks = true): string {
    const root = makeRepo();
    gitIn(root, "checkout", "-q", "-b", "main");
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "DAT-6": { status: "applied", blocking: true } } }));
    write(root, ".zita/rules/casts.yml", CAST_RULE);
    writeRoles(root);
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, files: { lockfiles: [] } }));
    write(root, "src/orders.ts", "export const a = 1;\n");
    gitIn(root, "add", "-A");
    gitIn(root, "commit", "-qm", "start", "--no-verify");
    gitIn(root, "config", "init.defaultBranch", "main");
    gitIn(root, "checkout", "-q", "-b", "work");
    write(root, "src/orders.ts", code);
    if (hooks) writeZitaHooks(root);
    return root;
  }

  /** What the pre-push hook prints and its exit code, as `zita check push` gives them. */
  async function hook(root: string): Promise<{ code: number; printed: string[] }> {
    const printed: string[] = [];
    const code = await checkStage("push", root, { out: (text) => printed.push(text), err: (text) => printed.push(text) });
    return { code, printed };
  }
  const REUSED = /^zita: push checks reused from \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(same change, checks unchanged\)$/;

  test("a blocking finding refuses the command with what the hook prints; the hook then reuses the run", async () => {
    const root = pushRepo("export const a = input as Order;\n");
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);

    const result = (await emit("tool_call", bash("git push -u origin HEAD"), ctx)) as Result;

    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("zita stopped the push: the checks found 1 blocking problem.");
    expect(result?.reason).toContain("input as Order");
    const after = await hook(root);
    expect(after.code).toBe(1);
    expect(after.printed[0]).toMatch(REUSED);
    expect(after.printed.slice(1).join("\n")).toBe(result?.reason);
    // The status line said the checks ran, and was cleared after.
    const shown = ctx.statuses.filter((status) => status.key === "zita-push-check");
    expect(shown[0]?.text).toMatch(/^zita: push checks before git push · [\d.]+ s$/);
    expect(shown.at(-1)?.text).toBeUndefined();
  });

  test("nothing blocking, the command runs, and the hook reuses the run in place of running the checks", async () => {
    const root = pushRepo("export const a = 2;\n");
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);

    expect(await emit("tool_call", bash("git add -A && git commit -qm work && git push"), ctx)).toBeUndefined();

    const after = await hook(root);
    expect(after).toEqual({ code: 0, printed: [expect.stringMatching(REUSED)] });
    expect(ctx.notifications).toEqual([]);
  });

  test("without zita's pre-push hook, or for a command that does not push, nothing runs", async () => {
    const { emit } = loadExtension(zita);
    const unhooked = pushRepo("export const a = input as Order;\n", false);
    const ctx = makeContext(unhooked);
    expect(await emit("tool_call", bash("git push"), ctx)).toBeUndefined();
    const hooked = pushRepo("export const a = input as Order;\n");
    const other = makeContext(hooked);
    expect(await emit("tool_call", bash("git status && git log -n 1"), other)).toBeUndefined();
    expect([...ctx.statuses, ...other.statuses]).toEqual([]);
  });

  test("a push that skips the hooks is still refused as one, before any check runs", async () => {
    const root = pushRepo("export const a = input as Order;\n");
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);
    const result = (await emit("tool_call", bash("git push --no-verify"), ctx)) as Result;
    expect(result?.reason).toMatch(/^Refused: `git push --no-verify` would skip/);
    expect(ctx.statuses).toEqual([]);
  });

  test("stopped with the agent's run, the checks end and the command does not run", async () => {
    const root = pushRepo("export const a = 2;\n");
    const { emit } = loadExtension(zita);
    const controller = new AbortController();
    controller.abort();
    const ctx = { ...makeContext(root), signal: controller.signal };
    expect(await emit("tool_call", bash("git push"), ctx)).toEqual({ block: true, reason: PUSH_CHECK_STOPPED });
  });

  test("a blocking result lets a command that runs anything before its push go on, tells the developer, and leaves the verdict to the hook", async () => {
    const root = pushRepo("export const a = input as Order;\n");
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);

    expect(await emit("tool_call", bash("./fix-casts.sh && git push"), ctx)).toBeUndefined();

    expect(ctx.notifications).toEqual([{ message: expect.stringContaining("the pre-push hook decides"), level: "info" }]);
    // Nothing changed the files: the hook reuses the run, and blocks.
    const after = await hook(root);
    expect(after.code).toBe(1);
    expect(after.printed[0]).toMatch(REUSED);
  });

  test("a push that may go from another checkout runs no check here", async () => {
    const root = pushRepo("export const a = input as Order;\n");
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);
    for (const command of ["git -C ../other push", "cd ../other && git push"]) expect(await emit("tool_call", bash(command), ctx), command).toBeUndefined();
    expect(ctx.statuses).toEqual([]);
  });
});
