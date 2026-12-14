/**
 * Session seam: zita tells the developer, once at session start and in
 * `/zita status`, when its git hooks are not installed in the checkout. It
 * only reads the hooks folder.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CLI_FILE as CLI } from "../src/align.ts";
import { installHooks } from "../src/hooks.ts";
import { zitaWith } from "../src/index.ts";
import { makeDir, makeRepo, write, writeAllApplied, writeRoles } from "./helpers.ts";

const INSTALL = `node ${CLI} hooks install`;

beforeEach(() => {
  vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  vi.stubEnv("TYPESAFE_API_KEY", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

type Handler = (event: unknown, ctx: unknown) => unknown;

/** zita in a fake pi, for a session in `cwd`, with no reviewers. */
function session(cwd: string) {
  const handlers = new Map<string, Handler[]>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const notifications: { message: string; level: string }[] = [];
  const sent: unknown[] = [];
  let activeTools: string[] = [];
  const entries: unknown[] = [];
  const api = {
    on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
      commands.set(name, options),
    registerTool: (tool: { name: string }) => {
      activeTools = [...activeTools, tool.name];
    },
    registerShortcut: () => undefined,
    registerMessageRenderer: () => undefined,
    getActiveTools: () => activeTools,
    setActiveTools: (names: string[]) => {
      activeTools = names;
    },
    getCommands: () => [],
    sendMessage: (message: unknown) => sent.push(message),
    sendUserMessage: (message: unknown) => sent.push(message),
    appendEntry: () => undefined,
  };
  zitaWith({ reviewers: [] })(api as never);
  const ctx = {
    cwd,
    hasUI: true,
    mode: "rpc",
    model: { provider: "fake", id: "model" },
    modelRegistry: { streamSimple: () => undefined },
    isIdle: () => true,
    sessionManager: {
      getHeader: () => ({ id: "session-1" }),
      getSessionId: () => "session-1",
      getEntries: () => entries,
      getBranch: () => entries,
      getLeafId: () => null,
    },
    ui: {
      notify: (message: string, level: string) => notifications.push({ message, level }),
      setStatus: () => undefined,
      setWidget: () => undefined,
      custom: () => Promise.resolve(),
    },
  };
  const emit = async (name: string, event: unknown) => {
    for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
  };
  return {
    notifications,
    sent,
    start: () => emit("session_start", { type: "session_start", reason: "startup" }),
    stop: () => emit("session_shutdown", { type: "session_shutdown" }),
    command: (args: string) => commands.get("zita")!.handler(args, ctx),
  };
}

/** A repo where zita is active and raises no other warning at session start. */
function zitaRepo(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  writeAllApplied(root);
  writeRoles(root);
  return root;
}

const hooksDir = (root: string) => join(root, ".git", "hooks");

async function install(root: string): Promise<void> {
  const output = { out: () => undefined, err: (line: string) => expect.fail(line) };
  expect(await installHooks(root, { node: process.execPath, cli: CLI }, output)).toBe(0);
}

/** Every file in the hooks folder with its content and mode, to show nothing changed. */
function snapshot(root: string): Record<string, string> {
  const dir = hooksDir(root);
  return Object.fromEntries(
    readdirSync(dir).map((name) => [name, `${statSync(join(dir, name)).mode} ${readFileSync(join(dir, name), "utf8")}`]),
  );
}

/** The notices zita gives at the start of a session in `root`; the session is then shut down. */
async function noticesAtStart(root: string) {
  const pi = session(root);
  await pi.start();
  await pi.stop();
  return { notifications: pi.notifications, sent: pi.sent };
}

/** The hooks block that `/zita status` shows in `root`, from its heading to the end of the block. */
async function statusHooks(root: string) {
  const pi = session(root);
  await pi.start();
  pi.notifications.length = 0;
  await pi.command("status");
  await pi.stop();
  expect(pi.notifications).toHaveLength(1);
  const { message, level } = pi.notifications[0]!;
  const start = message.indexOf("Git hooks");
  expect(start).toBeGreaterThanOrEqual(0);
  return { block: message.slice(start), level };
}

describe("at session start", () => {
  test("a checkout with no hooks gets one notice with the install command, and the agent is not told", async () => {
    const root = zitaRepo();
    const before = snapshot(root);

    const { notifications, sent } = await noticesAtStart(root);

    expect(notifications).toEqual([
      {
        message: [
          `zita: Git hooks in ${hooksDir(root)}: not all zita's, so git does not run zita's checks at commit and push.`,
          "  pre-commit: missing",
          "  pre-push: missing",
          `  Install them, from inside the repo: ${INSTALL}`,
        ].join("\n"),
        level: "warning",
      },
    ]);
    expect(sent).toEqual([]);
    expect(snapshot(root)).toEqual(before);
  });

  test("a checkout with zita's hooks installed gets no notice", async () => {
    const root = zitaRepo();
    await install(root);
    expect((await noticesAtStart(root)).notifications).toEqual([]);
  });

  test("another tool's hook gets the notice, and nothing in the hooks folder changes", async () => {
    const root = zitaRepo();
    await install(root);
    write(root, ".git/hooks/pre-push", "#!/bin/sh\nexit 0\n");
    const before = snapshot(root);

    const { notifications } = await noticesAtStart(root);

    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.message).toContain(`  pre-push: ${join(hooksDir(root), "pre-push")} is not zita's`);
    expect(notifications[0]!.message).toContain("  pre-commit: installed, runs `zita check commit`");
    expect(notifications[0]!.message).toContain(INSTALL);
    expect(snapshot(root)).toEqual(before);
  });

  test("a repo where zita is off gets no notice", async () => {
    const root = makeRepo();
    expect((await noticesAtStart(root)).notifications).toEqual([]);
  });
});

describe("/zita status", () => {
  test("says when both hooks are zita's", async () => {
    const root = zitaRepo();
    await install(root);
    expect(await statusHooks(root)).toEqual({
      block: [
        `Git hooks in ${hooksDir(root)}:`,
        "  pre-commit: installed, runs `zita check commit`",
        "  pre-push: installed, runs `zita check push`",
      ].join("\n"),
      level: "info",
    });
  });

  test("says when they are missing, with the install command", async () => {
    const root = zitaRepo();
    const { block, level } = await statusHooks(root);
    expect(block).toBe(
      [
        `Git hooks in ${hooksDir(root)}: not all zita's, so git does not run zita's checks at commit and push.`,
        "  pre-commit: missing",
        "  pre-push: missing",
        `  Install them, from inside the repo: ${INSTALL}`,
      ].join("\n"),
    );
    expect(level).toBe("warning");
  });

  test("names another tool's hook, and a kept hook beside it that blocks the install", async () => {
    const root = zitaRepo();
    const hook = write(root, ".git/hooks/pre-commit", "#!/bin/sh\nexit 0\n");
    chmodSync(hook, 0o755);
    write(root, ".git/hooks/pre-commit.before-zita", "#!/bin/sh\nexit 0\n");
    write(root, ".git/hooks/pre-push", "#!/bin/sh\nexit 0\n");
    const { block } = await statusHooks(root);
    expect(block.split("\n").slice(1, 3)).toEqual([
      `  pre-commit: ${hook} is not zita's, and ${hook}.before-zita already holds a kept hook. Move one of them away, then install again.`,
      `  pre-push: ${join(hooksDir(root), "pre-push")} is not zita's`,
    ]);
  });

  test("names a kept hook left over from an earlier install, which git does not run", async () => {
    const root = zitaRepo();
    await install(root);
    const hook = join(hooksDir(root), "pre-push");
    renameSync(hook, `${hook}.before-zita`);
    const { block } = await statusHooks(root);
    expect(block.split("\n")[2]).toBe(`  pre-push: missing; ${hook}.before-zita is left from an earlier install and git does not run it`);
  });

  test("in a linked worktree, reads the main checkout's hooks, where git runs them from", async () => {
    const root = zitaRepo();
    execFileSync("git", ["-C", root, "add", "."]);
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start", "--no-verify"]);
    const worktree = join(makeDir("zita-worktree-"), "linked");
    execFileSync("git", ["-C", root, "worktree", "add", "-q", worktree]);
    expect((await statusHooks(worktree)).block.split("\n")[0]).toBe(
      `Git hooks in ${hooksDir(root)}: not all zita's, so git does not run zita's checks at commit and push.`,
    );

    await install(worktree);
    expect((await statusHooks(worktree)).block.split("\n")[0]).toBe(`Git hooks in ${hooksDir(root)}:`);
    expect((await noticesAtStart(worktree)).notifications).toEqual([]);
  });

  test("says when git reads the hooks from outside the git folder", async () => {
    const root = zitaRepo();
    const outside = makeDir("zita-hooks-");
    mkdirSync(join(outside, "hooks"));
    execFileSync("git", ["-C", root, "config", "core.hooksPath", join(outside, "hooks")]);
    const { block, level } = await statusHooks(root);
    expect(block).toBe(
      `Git hooks: git reads this checkout's hooks from ${join(outside, "hooks")} (core.hooksPath), outside its git folder. zita only installs into the git folder, so nothing in the repo or in other repos changes. Unset core.hooksPath to install zita's hooks. Until then, git does not run zita's checks at commit and push. Then run: ${INSTALL}`,
    );
    expect(level).toBe("warning");
  });
});
