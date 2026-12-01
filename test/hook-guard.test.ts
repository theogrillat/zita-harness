import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import zita from "../src/index.ts";
import { loadExtension, makeContext, makeRepo, write } from "./helpers.ts";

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
