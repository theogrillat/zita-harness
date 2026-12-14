/**
 * Command seam: the commit and push hooks follow a live pi session's zone
 * override, through its record, and never one whose session or process is
 * gone. The built `zita check` runs on temporary repos, beside zita loaded
 * into a fake pi in this process.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { repoHome } from "../src/home.ts";
import { zitaWith } from "../src/index.ts";
import { processStart, saveRecord } from "../src/zone-records.ts";
import { makeDir, write, writeRoles } from "./helpers.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");

const home = makeDir("zita-home-");
const globalConfig = join(home, "gitconfig");
writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
const env = { ...process.env, ZITA_HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" };

const run = (command: string, args: readonly string[], cwd: string) => {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
};
const git = (cwd: string, ...args: string[]) => run("git", args, cwd);
const check = (cwd: string) => run(process.execPath, [CLI, "check", "commit"], cwd);

const castRule = `id: no-blind-casts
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

/** A repo where DAT-6 is applied and blocking, with its cast rule, `zones` as the repo default, and a cast waiting to be committed. */
function castRepo(zones?: unknown): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: { "DAT-6": { status: "applied", blocking: true } }, ...(zones === undefined ? {} : { zones }) }));
  writeRoles(root);
  write(root, ".zita/rules/casts.yml", castRule);
  write(root, "src/clock.ts", "export const now = () => 0;\n");
  git(root, "add", ".");
  expect(git(root, "commit", "-qm", "start", "--no-verify").code).toBe(0);
  write(root, "src/user.ts", "export const user = input as User;\n");
  return root;
}

const records = (root: string) => {
  const dir = join(repoHome(root, env), "zone-overrides");
  return existsSync(dir) ? readdirSync(dir) : [];
};

/** zita loaded into a fake pi, for a session in `cwd`: only what the zone commands and session events need. */
function session(cwd: string) {
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const notifications: string[] = [];
  const api = {
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options),
    registerTool: () => undefined,
    registerShortcut: () => undefined,
    registerMessageRenderer: () => undefined,
    getActiveTools: () => [],
    setActiveTools: () => undefined,
    sendMessage: () => undefined,
    appendEntry: () => undefined,
  };
  zitaWith({ reviewers: [] })(api as never);
  const ctx = {
    cwd,
    hasUI: true,
    modelRegistry: { streamSimple: () => undefined },
    isIdle: () => true,
    sessionManager: { getHeader: () => ({ id: "s" }), getSessionId: () => "s", getEntries: () => [], getBranch: () => [], getLeafId: () => null },
    ui: { notify: (message: string) => notifications.push(message), setStatus: () => undefined, setWidget: () => undefined, custom: () => Promise.resolve() },
  };
  const emit = async (name: string, event: unknown) => {
    for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
  };
  return { emit, notifications, command: (args: string) => commands.get("zita")!.handler(args, ctx) };
}

beforeEach(() => {
  vi.stubEnv("ZITA_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the hooks and a session's zone override", () => {
  test("a commit made while a session holds an override follows it; once the session ends, the repo default", async () => {
    const root = castRepo();
    expect(check(root).code).toBe(1);

    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    await pi.command("zone off DAT");
    expect(records(root)).toEqual([`${String(process.pid)}.json`]);
    const during = check(root);
    expect(during.code).toBe(0);
    expect(during.stdout).toContain(`zita: 1 zone off at this commit; their checks do not run:\n- DAT (data and state): session override (pi process ${String(process.pid)})`);

    await pi.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
    expect(records(root)).toEqual([]);
    const after = check(root);
    expect(after.code).toBe(1);
    expect(after.stderr).toContain("DAT-6 · No blind casts");
  });

  test("a session can turn on a zone the repo has off, and the commit follows it until the override is reset", async () => {
    const root = castRepo({ DAT: "off" });
    const before = check(root);
    expect(before.code).toBe(0);
    expect(before.stdout).toContain("- DAT (data and state): repo default");

    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    await pi.command("zone on DAT");
    expect(check(root).code).toBe(1);
    await pi.command("zone reset");
    expect(records(root)).toEqual([]);
    expect(check(root).code).toBe(0);
    await pi.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
  });

  test("a record left by a pi process killed without cleanup is ignored and removed", async () => {
    const root = castRepo();
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const pid = child.pid!;
    await new Promise((done) => setTimeout(done, 200));
    const started = processStart(pid);
    expect(started).not.toBeNull();
    expect(await saveRecord(repoHome(root, env), { pid, started }, new Map([["DAT", "off"]]))).toBeNull();
    expect(check(root).code).toBe(0);

    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGKILL");
    await exited;
    const after = check(root);
    expect(after.code).toBe(1);
    expect(after.stdout).not.toContain("zone off");
    expect(records(root)).toEqual([]);
  });

  test("a record naming a live process with another start time is someone else's: ignored and removed", async () => {
    const root = castRepo();
    expect(await saveRecord(repoHome(root, env), { pid: process.pid, started: "Thu Jan  1 00:00:00 1970" }, new Map([["DAT", "off"]]))).toBeNull();
    expect(check(root).code).toBe(1);
    expect(records(root)).toEqual([]);
  });
});
