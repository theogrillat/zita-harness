import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { CHECKS } from "../src/checks.ts";

/** A throwaway directory, resolved through symlinks (macOS /var → /private/var). */
export function makeDir(prefix = "zita-"): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/** A throwaway git repository with no commits. */
export function makeRepo(): string {
  const root = makeDir();
  execFileSync("git", ["-C", root, "init", "-q"], { stdio: "ignore" });
  return root;
}

export function write(root: string, path: string, content: string): string {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

/** Writes `.zita/checks.json` giving every check ID `applied`, so the manifest raises no flag. */
export function writeAllApplied(root: string): string {
  return write(root, ".zita/checks.json", JSON.stringify({ checks: allApplied() }));
}

/** The `checks` entries of a manifest that gives every check ID `applied`. */
export function allApplied(): Record<string, { status: string; reason?: string }> {
  return Object.fromEntries(CHECKS.map((check) => [check.id, { status: "applied" }]));
}

/**
 * Writes `.zita/roles.json`. By default one project at the repo root, where
 * TypeScript under `src/` is domain code and `*.test.ts` files are tests.
 */
export function writeRoles(root: string, projects: unknown[] = [DEFAULT_PROJECT]): string {
  return write(root, ".zita/roles.json", JSON.stringify({ projects }));
}

const DEFAULT_PROJECT = {
  name: "app",
  root: ".",
  roles: { domain: { include: ["src/**/*.ts"], exclude: ["**/*.test.ts"] }, test: { include: ["**/*.test.ts"] } },
};

type Handler = (event: unknown, ctx: unknown) => unknown;

/**
 * Session seam: a stand-in for pi's ExtensionAPI that records every call the
 * extension makes, and lets a test fire the events and commands it registered.
 * `skills` is what `getCommands()` reports as installed skills: a name, or a
 * name and the `SKILL.md` pi loaded it from.
 */
export function loadExtension(
  factory: (pi: never) => void,
  options: { skills?: (string | { name: string; path: string })[] } = {},
) {
  const calls: string[] = [];
  const sent: { content: unknown; options: unknown }[] = [];
  const handlers = new Map<string, Handler[]>();
  const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  const api = new Proxy(
    {},
    {
      get: (_target, method: string) =>
        (...args: unknown[]) => {
          switch (method) {
            case "on": {
              const event = args[0] as string;
              calls.push(`on:${event}`);
              handlers.set(event, [...(handlers.get(event) ?? []), args[1] as Handler]);
              return;
            }
            case "registerCommand":
              calls.push(`registerCommand:${String(args[0])}`);
              commands.set(args[0] as string, (args[1] as { handler: (args: string, ctx: unknown) => Promise<void> }).handler);
              return;
            case "getCommands":
              return (options.skills ?? []).map((skill) =>
                typeof skill === "string"
                  ? { name: `skill:${skill}`, source: "skill" }
                  : { name: `skill:${skill.name}`, source: "skill", sourceInfo: { path: skill.path } },
              );
            case "sendUserMessage":
              sent.push({ content: args[0], options: args[1] });
              return;
            default:
              calls.push(method);
          }
        },
    },
  );
  factory(api as never);

  /** Fires an event the way pi does: every handler in order. Returns the last result. */
  const emit = async (event: string, payload: unknown, ctx: unknown): Promise<unknown> => {
    let result: unknown;
    for (const handler of handlers.get(event) ?? []) {
      const returned = await handler(payload, ctx);
      if (returned !== undefined) result = returned;
    }
    return result;
  };
  return { calls, commands, emit, sent };
}

/** A command and event context for the session seam. It records what is shown. */
export function makeContext(cwd: string, sessionId = "session-1", idle = true) {
  const notifications: { message: string; level: string }[] = [];
  return {
    cwd,
    hasUI: true,
    ui: { notify: (message: string, level: string) => notifications.push({ message, level }) },
    sessionManager: { getSessionId: () => sessionId },
    isIdle: () => idle,
    notifications,
  };
}

/** Every file under `root` with its modification time, `.git/` excluded. */
export function listFiles(root: string): Record<string, number> {
  const files: Record<string, number> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== ".git") walk(path);
      } else files[relative(root, path)] = statSync(path).mtimeMs;
    }
  };
  walk(root);
  return files;
}
