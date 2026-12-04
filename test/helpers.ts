import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { onTestFailed, onTestFinished } from "vitest";
import { CHECKS } from "../src/checks.ts";
import { HOOK_MARKER, HOOK_NAMES } from "../src/hooks.ts";
import type { RoleMap } from "../src/roles.ts";
import { parseStack, type Stack } from "../src/stack.ts";
import type { Provenance } from "../src/turn-end/provenance.ts";

/** The real timer, kept before any test fakes the clock. */
const realSetTimeout = globalThis.setTimeout;

/** Lets the real event loop turn once: pending file system work and every queued promise go first. */
export function nextTurn(): Promise<void> {
  return new Promise((done) => {
    realSetTimeout(done, 5);
  });
}

/**
 * Waits until `assertion` passes, turning the real event loop and never a fake clock. It waits
 * for an event, not for a length of time: `vi.waitFor` gives up after one real second and moves
 * a fake clock on each poll, so on a loaded machine it fails, or lets a debounce fire, at random.
 * The test's own timeout bounds it; if the test fails while it waits, the last assertion error is
 * printed, and the wait ends with the test. `onEachTurn` runs before each new try.
 */
export async function until(assertion: () => void, onEachTurn?: () => Promise<unknown>): Promise<void> {
  let waiting = true;
  let ended = false;
  let lastError: unknown;
  onTestFailed(() => {
    if (waiting) console.error("Still waiting on:", lastError);
  });
  onTestFinished(() => {
    ended = true;
  });
  try {
    for (;;) {
      try {
        assertion();
        return;
      } catch (error) {
        if (ended) throw error;
        lastError = error;
        await nextTurn();
        await onEachTurn?.();
      }
    }
  } finally {
    waiting = false;
  }
}

/** Where a line a test logs comes from, for tests that are not about it. */
export const PROVENANCE: Provenance = {
  branch: "feature",
  commit: "1111111111111111111111111111111111111111",
  base: "0000000000000000000000000000000000000000",
  repo: { name: "app", url: "https://example.com/team/app.git" },
  developer: { name: "Ada Lovelace", email: "ada@example.com" },
};

/** A throwaway directory, resolved through symlinks (macOS /var → /private/var). */
export function makeDir(prefix = "zita-"): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/**
 * A pi CLI that answers no model call: point `process.argv[1]` at it so a
 * test that sets no fake model never launches anything else as pi. A model
 * call fails with "no model in this test".
 */
export function noModel(): string {
  return write(makeDir("no-model-"), "no-model.mjs", 'process.stderr.write("no model in this test");\nprocess.exit(1);\n');
}

/** A throwaway git repository with no commits. */
export function makeRepo(): string {
  const root = makeDir();
  execFileSync("git", ["-C", root, "init", "-q"], { stdio: "ignore" });
  return root;
}

/**
 * Puts stand-ins for zita's git hooks in `.git/hooks/` of the repo at `root`: they carry
 * zita's marker, so zita counts them as installed and gives no notice about them, and they
 * do nothing when git runs them. For tests that are not about the hooks.
 */
export function writeZitaHooks(root: string): void {
  for (const name of HOOK_NAMES) {
    const file = join(root, ".git", "hooks", name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `#!/bin/sh\n${HOOK_MARKER}: ${name}\nexit 0\n`, { mode: 0o755 });
  }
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

/** The `files` section of a repo that has no lockfile: with it, the change's size (CTX-1) is measured. */
const NO_LOCKFILES = { lockfiles: [] };

/** The text of a `.zita/stack.json` that says only that the repo has no lockfile. */
export const NO_LOCKFILES_STACK = JSON.stringify({ version: 1, files: NO_LOCKFILES });

/**
 * The text of a `.zita/stack.json` that says each project is TypeScript and
 * names the compiler configs it is read with, as paths from the project's
 * root, and that the repo has no lockfile. By default one project `app`, read
 * with `tsconfig.json` at its root.
 */
export function typeScriptStack(projects: Record<string, string | string[]> = { app: "tsconfig.json" }): string {
  return JSON.stringify({
    version: 1,
    projects: Object.fromEntries(Object.entries(projects).map(([name, typeConfig]) => [name, { language: "typescript", typeConfig }])),
    files: NO_LOCKFILES,
  });
}

/** Writes `.zita/stack.json` as `typeScriptStack` gives it. */
export function writeTypeScript(root: string, projects?: Record<string, string | string[]>): string {
  return write(root, ".zita/stack.json", typeScriptStack(projects));
}

/** A stack that says every project of `roles` is TypeScript, each read with `tsconfig.json` at its root. */
export function allTypeScript(roles: RoleMap): Stack {
  return parseStack(typeScriptStack(Object.fromEntries(roles.projects.map((project) => [project.name, "tsconfig.json"]))), roles);
}

/**
 * Writes `.zita/stack.json` with pigen's vitest commands for `project`, a
 * TypeScript project at the folder holding `.zita/`, read with `tsconfig.json`
 * there: the tests the change affects at turn end and push, with a JUnit and
 * an LCOV reporter.
 */
export function writeVitestTests(root: string, project = "app"): string {
  const pigen = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "pigen", ".zita", "stack.json"), "utf8")) as {
    projects: { packages: { tests: { command: string[]; related: string[]; shuffle: string[] } } };
  };
  const at = (args: string[]) => ["node_modules/.bin/vitest", ...args.slice(1)];
  const { command, related, shuffle } = pigen.projects.packages.tests;
  return write(
    root,
    ".zita/stack.json",
    JSON.stringify({ version: 1, projects: { [project]: { language: "typescript", typeConfig: "tsconfig.json", tests: { command: at(command), related: at(related), shuffle } } }, files: NO_LOCKFILES }),
  );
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
  const statuses: { key: string; text: string | undefined }[] = [];
  return {
    cwd,
    hasUI: true,
    ui: {
      notify: (message: string, level: string) => notifications.push({ message, level }),
      setStatus: (key: string, text: string | undefined) => statuses.push({ key, text }),
    },
    sessionManager: { getSessionId: () => sessionId },
    isIdle: () => idle,
    notifications,
    statuses,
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

/** Languages, libraries, their constructs, pigen's package and folder names, and repo names. */
export const STACK_WORDS: readonly RegExp[] = [
  /\breact\b/i, /\bjsx\b/i, /\btsx?\b/i, /typescript/i, /javascript/i, /\bpython\b/i, /\bnode\b/i,
  /jotai/i, /tanstack/i, /zustand/i, /redux/i, /\bzod\b/i, /ts-pattern/i, /\bvue\b/i, /svelte/i,
  /\bhono\b/i, /electrobun/i, /\bbun\b/i, /vitest/i, /\bbiome\b/i, /ast-grep/i, /\bsdk\b/i,
  /\buse[A-Z]\w+/, /\bcontext\b/i, /\batom/i, /\bhook/i, /\bcomponent/i, /\brender/i, /\beffect\b/i,
  /\binstanceof\b/, /\breadonly\b/, /\bDate\.now\b/, /Math\.random/, /\bcrypto\b/, /toSorted/, /\.exhaustive\(/,
  /\bpackages\//, /\bapps\//, /\bcommon\//, /\bfeatures\//, /\bdomain\//, /\badapters\//, /\bapp\//,
  /\bprotocol\b/i, /\bcatalog\b/i,
  /pigen/i, /belidor/i, /\bhush\b/i, /\bpi\b/i, /\bzita\b/i,
  /\bjest\b/i, /testing library/i, /a2ui/i, /tailwind/i, /shadcn/i, /\bvi\.\w+/, /abortsignal/i, /eventsource/i,
  /\bhttp\b/i, /\b[45]xx\b/i, /\bconsole\.\w+/, /@ts-/, /\bRecord</, /agents\.md/i, /routes\.ts/,
];
