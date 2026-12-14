/**
 * Session seam: zita no longer checks at commit or push, and an old zita hook
 * would refuse every commit. At session start, zita removes its own hooks
 * from the checkout (marked `# zita-hook`), puts back the hooks they kept,
 * and says so to the developer in one line. A hook that is not zita's is
 * never touched.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CLI_FILE } from "../src/align.ts";
import { zitaWith } from "../src/index.ts";
import { makeDir, makeRepo, write, writeAllApplied, writeRoles } from "./helpers.ts";
import { oldZitaHook } from "./old-hooks.ts";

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
  const api = {
    on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options),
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
    sessionManager: { getHeader: () => ({ id: "session-1" }), getSessionId: () => "session-1", getEntries: () => [], getBranch: () => [], getLeafId: () => null },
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
  return { notifications, sent, emit };
}

/** The notices zita gives at the start of a session in `root`, and what the agent was sent; the session is then shut down. */
async function atStart(root: string) {
  const pi = session(root);
  await pi.emit("session_start", { type: "session_start", reason: "startup" });
  await pi.emit("session_shutdown", { type: "session_shutdown" });
  return { notifications: pi.notifications, sent: pi.sent };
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
const hook = (root: string, name: string) => join(hooksDir(root), name);

function installOldHooks(root: string): void {
  mkdirSync(hooksDir(root), { recursive: true });
  for (const name of ["pre-commit", "pre-push"] as const) {
    writeFileSync(hook(root, name), oldZitaHook(name, CLI_FILE));
    chmodSync(hook(root, name), 0o755);
  }
}

/** The hook files in the hooks folder, git's own samples aside, with their content and mode. */
function hookFiles(root: string): Record<string, string> {
  const dir = hooksDir(root);
  return Object.fromEntries(
    readdirSync(dir)
      .filter((name) => !name.endsWith(".sample"))
      .map((name) => [name, `${String(statSync(join(dir, name)).mode)} ${readFileSync(join(dir, name), "utf8")}`]),
  );
}

describe("at session start", () => {
  test("zita's old hooks are removed, with one line for the developer and nothing for the agent", async () => {
    const root = zitaRepo();
    installOldHooks(root);

    const { notifications, sent } = await atStart(root);

    expect(notifications).toEqual([
      { message: `zita: removed its old pre-commit and pre-push hooks from ${hooksDir(root)}. zita no longer checks at commit or push.`, level: "info" },
    ]);
    expect(sent).toEqual([]);
    expect(hookFiles(root)).toEqual({});
  });

  test("a hook an old zita kept beside its own is put back as it was, and git runs it again on commit", async () => {
    const root = zitaRepo();
    installOldHooks(root);
    const ran = join(root, ".git", "ran");
    const original = `#!/bin/sh\necho kept >> '${ran}'\nexit 0\n`;
    writeFileSync(`${hook(root, "pre-commit")}.before-zita`, original);
    chmodSync(`${hook(root, "pre-commit")}.before-zita`, 0o755);

    const { notifications } = await atStart(root);

    expect(notifications.map((notice) => notice.message)).toEqual([
      `zita: removed its old pre-commit and pre-push hooks from ${hooksDir(root)}, and put back the pre-commit hook that was there before. zita no longer checks at commit or push.`,
    ]);
    expect(readFileSync(hook(root, "pre-commit"), "utf8")).toBe(original);
    expect(existsSync(`${hook(root, "pre-commit")}.before-zita`)).toBe(false);
    execFileSync("git", ["-C", root, "add", "."]);
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start"]);
    expect(readFileSync(ran, "utf8")).toBe("kept\n");
  });

  test("a second session finds nothing left and says nothing", async () => {
    const root = zitaRepo();
    installOldHooks(root);
    await atStart(root);

    expect((await atStart(root)).notifications).toEqual([]);
  });

  test("another tool's hooks are left exactly as they are, and nothing is said", async () => {
    const root = zitaRepo();
    mkdirSync(hooksDir(root), { recursive: true });
    writeFileSync(hook(root, "pre-commit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(hook(root, "pre-push"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(`${hook(root, "pre-push")}.before-zita`, "#!/bin/sh\nexit 1\n");
    const before = hookFiles(root);

    expect((await atStart(root)).notifications).toEqual([]);
    expect(hookFiles(root)).toEqual(before);
  });

  test("a checkout with no .zita/ still loses zita's old hooks, which would refuse every commit there too", async () => {
    const root = makeRepo();
    installOldHooks(root);

    const { notifications } = await atStart(root);

    expect(notifications.map((notice) => notice.message)).toEqual([
      `zita: removed its old pre-commit and pre-push hooks from ${hooksDir(root)}. zita no longer checks at commit or push.`,
    ]);
    expect(hookFiles(root)).toEqual({});
  });

  test("a linked worktree removes them from the main checkout's hooks folder, where git runs them from", async () => {
    const root = zitaRepo();
    execFileSync("git", ["-C", root, "add", "."]);
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start", "--no-verify"]);
    installOldHooks(root);
    const worktree = join(makeDir("zita-worktree-"), "linked");
    execFileSync("git", ["-C", root, "worktree", "add", "-q", worktree]);

    const { notifications } = await atStart(worktree);

    expect(notifications.map((notice) => notice.message)).toEqual([
      `zita: removed its old pre-commit and pre-push hooks from ${hooksDir(root)}. zita no longer checks at commit or push.`,
    ]);
    expect(hookFiles(root)).toEqual({});
  });

  test("a hooks folder outside the git folder is not touched, and nothing is said", async () => {
    const root = zitaRepo();
    const outside = join(makeDir("zita-hooks-"), "hooks");
    mkdirSync(outside);
    const old = join(outside, "pre-commit");
    writeFileSync(old, oldZitaHook("pre-commit", CLI_FILE), { mode: 0o755 });
    execFileSync("git", ["-C", root, "config", "core.hooksPath", outside]);

    expect((await atStart(root)).notifications).toEqual([]);
    expect(existsSync(old)).toBe(true);
  });
});
