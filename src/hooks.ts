/**
 * `zita hooks install` and `zita hooks uninstall`: zita's git hooks.
 *
 * The hooks go in the checkout's own git folder, so nothing in the repo
 * changes and a teammate gets no hook. Each one calls zita's command by its
 * full path, with its stage: pre-commit runs `check commit`, pre-push runs
 * `check push`. A hook that was already there is kept beside it, renamed, and
 * runs first; uninstalling puts it back as it was.
 */
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { HOOK_STAGES, type Output } from "./gate.ts";
import { describeStatus, resolveStatus } from "./status.ts";

/** The line that marks a hook as zita's. A hook without it is never touched. */
export const HOOK_MARKER = "# zita-hook";
/** Where a hook that was there before zita's waits while zita's is installed. */
const KEPT_SUFFIX = ".before-zita";

type HookName = keyof typeof HOOK_STAGES;
export const HOOK_NAMES = Object.keys(HOOK_STAGES) as HookName[];

/** What the hooks call: node and zita's command, by their full paths. */
export interface ZitaCommand {
  node: string;
  cli: string;
}

/** A word the shell reads back as `value`, whatever it holds. */
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The text of one hook. It runs the kept hook first, with the same arguments
 * and input, and stops when that one fails. Then it runs zita from `dir`, the
 * folder holding `.zita/`, relative to the checkout's root, where git runs
 * hooks. When zita's command is gone, it says so and lets git go on.
 */
export function hookScript(name: HookName, command: ZitaCommand, dir: string): string {
  const stage = HOOK_STAGES[name];
  // pre-push reads the refs being pushed on its input; the kept hook needs them too.
  const input = name === "pre-push";
  return [
    "#!/bin/sh",
    `${HOOK_MARKER}: ${name}`,
    "# Installed by `zita hooks install`. `zita hooks uninstall` removes it and puts back the hook it kept.",
    `kept="$(dirname "$0")/${name}${KEPT_SUFFIX}"`,
    ...(input
      ? [
          'input=$(mktemp) || exit 1',
          `trap 'rm -f "$input"' EXIT`,
          'cat > "$input"',
          'if [ -x "$kept" ]; then "$kept" "$@" < "$input" || exit $?; fi',
        ]
      : ['if [ -x "$kept" ]; then "$kept" "$@" || exit $?; fi']),
    `node=${quote(command.node)}`,
    '[ -x "$node" ] || node=node',
    `cli=${quote(command.cli)}`,
    'if [ ! -f "$cli" ]; then',
    `  echo "zita: $cli is gone, so this ${stage} is not checked. Reinstall zita, or delete $0." >&2`,
    "  exit 0",
    "fi",
    `"$node" "$cli" check ${stage} ${quote(dir)}`,
    "exit $?",
    "",
  ].join("\n");
}

/** What git prints for `args` run in `cwd`, trimmed, or `null` when it fails. */
export function git(cwd: string, args: readonly string[]): string | null {
  const run = spawnSync("git", args, { cwd, encoding: "utf8" });
  return run.status === 0 ? run.stdout.trim() : null;
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

const isInside = (path: string, dir: string) => path === dir || path.startsWith(`${dir}${sep}`);

/**
 * The folder git reads this checkout's hooks from, or why zita will not
 * write there: it must be inside the checkout's git folder, so that nothing
 * tracked and no other repo is touched.
 */
function hooksDir(cwd: string): { dir: string } | { problem: string } {
  const dir = git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"]);
  const gitDirs = ["--git-dir", "--git-common-dir"].flatMap((flag) => git(cwd, ["rev-parse", "--path-format=absolute", flag]) ?? []);
  if (dir === null || gitDirs.length === 0) return { problem: `${cwd} is not inside a git repo.` };
  const resolved = real(dir);
  if (gitDirs.some((gitDir) => isInside(resolved, real(gitDir)))) return { dir };
  return {
    problem: `git reads this checkout's hooks from ${dir} (core.hooksPath), outside its git folder. zita only installs into the git folder, so nothing in the repo or in other repos changes. Unset core.hooksPath to install zita's hooks.`,
  };
}

/** Whose a hook file is: none there, zita's, or another's. */
type HookKind = "none" | "zita" | "other";

/** Why a hook cannot be installed: another's hook is there, and a kept one already sits beside it. */
const keptConflict = (path: string, kept: string) =>
  `${path} is not zita's, and ${kept} already holds a kept hook. Move one of them away, then install again.`;

async function kind(path: string): Promise<HookKind> {
  try {
    await lstat(path);
  } catch {
    return "none";
  }
  try {
    return (await readFile(path, "utf8")).split("\n").some((line) => line.startsWith(HOOK_MARKER)) ? "zita" : "other";
  } catch {
    return "other";
  }
}

async function exists(path: string): Promise<boolean> {
  return (await kind(path)) !== "none";
}

/** One of zita's hooks as it is in the hooks folder: whose it is, and whether a kept `.before-zita` hook sits beside it. */
interface HookState {
  name: HookName;
  path: string;
  kind: HookKind;
  /** The kept hook beside it, or `null` when there is none. */
  kept: string | null;
}

/** zita's hooks in a checkout's hooks folder, or why zita does not use that folder. */
export type CheckoutHooks = { state: "found"; dir: string; hooks: HookState[] } | { state: "unusable"; problem: string };

/** What is in the hooks folder git reads for `cwd`. Reads only; never writes. */
export async function readHooks(cwd: string): Promise<CheckoutHooks> {
  const found = hooksDir(cwd);
  if ("problem" in found) return { state: "unusable", problem: found.problem };
  const hooks = await Promise.all(
    HOOK_NAMES.map(async (name): Promise<HookState> => {
      const path = join(found.dir, name);
      const kept = `${path}${KEPT_SUFFIX}`;
      return { name, path, kind: await kind(path), kept: (await exists(kept)) ? kept : null };
    }),
  );
  return { state: "found", dir: found.dir, hooks };
}

/** The command a developer runs, inside the repo, to install the hooks of the zita at `cli`. */
function hooksInstallCommand(cli: string): string {
  return `node ${/^[\w./@+-]+$/.test(cli) ? cli : quote(cli)} hooks install`;
}

function describeHook(hook: HookState): string {
  switch (hook.kind) {
    case "zita":
      return `${hook.name}: installed, runs \`zita check ${HOOK_STAGES[hook.name]}\``;
    case "none":
      return hook.kept === null
        ? `${hook.name}: missing`
        : `${hook.name}: missing; ${hook.kept} is left from an earlier install and git does not run it`;
    case "other":
      return hook.kept === null
        ? `${hook.name}: ${hook.path} is not zita's`
        : `${hook.name}: ${keptConflict(hook.path, hook.kept)}`;
  }
}

const NOT_CHECKED = "git does not run zita's checks at commit and push";

/**
 * What `/zita status` shows about the hooks: each one's state, and, when one
 * is not zita's, the command that installs them. `flagged` is true unless both are zita's.
 */
export function describeHooks(found: CheckoutHooks, cli: string): { text: string; flagged: boolean } {
  if (found.state === "unusable")
    return { text: `Git hooks: ${found.problem} Until then, ${NOT_CHECKED}. Then run: ${hooksInstallCommand(cli)}`, flagged: true };
  const flagged = found.hooks.some((hook) => hook.kind !== "zita");
  const lines = [
    flagged ? `Git hooks in ${found.dir}: not all zita's, so ${NOT_CHECKED}.` : `Git hooks in ${found.dir}:`,
    ...found.hooks.map((hook) => `  ${describeHook(hook)}`),
  ];
  if (flagged) lines.push(`  Install them, from inside the repo: ${hooksInstallCommand(cli)}`);
  return { text: lines.join("\n"), flagged };
}

/** The notice at session start when zita's hooks are not both installed, or `null` when they are: what `/zita status` shows. */
export function hooksWarning(found: CheckoutHooks, cli: string): string | null {
  const { text, flagged } = describeHooks(found, cli);
  return flagged ? `zita: ${text}` : null;
}

/** `zita hooks install`, run inside the repo. Returns the exit code. */
export async function installHooks(cwd: string, command: ZitaCommand, { out, err }: Output): Promise<number> {
  const status = await resolveStatus(cwd);
  if (status.state !== "active") {
    err(`${describeStatus(status)} No hook installed.`);
    return 1;
  }
  const found = hooksDir(cwd);
  if ("problem" in found) {
    err(`${found.problem} No hook installed.`);
    return 1;
  }
  const dir = relative(status.gitRoot, dirname(status.zitaDir)).split(sep).join("/") || ".";
  await mkdir(found.dir, { recursive: true });
  let failed = false;
  for (const name of HOOK_NAMES) {
    const path = join(found.dir, name);
    const kept = `${path}${KEPT_SUFFIX}`;
    const current = await kind(path);
    if (current === "other" && (await exists(kept))) {
      err(`${name}: not installed. ${keptConflict(path, kept)}`);
      failed = true;
      continue;
    }
    if (current === "other") await rename(path, kept);
    await writeFile(path, hookScript(name, command, dir));
    await chmod(path, 0o755);
    const what = current === "zita" ? "updated" : "installed";
    out(`${name}: ${what} at ${path}, runs \`zita check ${HOOK_STAGES[name]}\`${current === "other" ? `. The hook that was there is kept at ${kept} and runs first` : ""}.`);
  }
  return failed ? 1 : 0;
}

/** `zita hooks uninstall`: removes zita's hooks and puts back the ones they kept. Returns the exit code. */
export async function uninstallHooks(cwd: string, { out, err }: Output): Promise<number> {
  const found = hooksDir(cwd);
  if ("problem" in found) {
    err(`${found.problem} No hook removed.`);
    return 1;
  }
  for (const name of HOOK_NAMES) {
    const path = join(found.dir, name);
    const kept = `${path}${KEPT_SUFFIX}`;
    const current = await kind(path);
    if (current === "other") {
      out(`${name}: ${path} is not zita's; left as it is.${(await exists(kept)) ? ` ${kept} is left too.` : ""}`);
      continue;
    }
    if (current === "zita") await rm(path);
    if (await exists(kept)) {
      await rename(kept, path);
      out(`${name}: ${current === "zita" ? "removed zita's hook and put" : "put"} back the hook that was there before.`);
    } else out(current === "zita" ? `${name}: removed zita's hook.` : `${name}: no zita hook installed.`);
  }
  return 0;
}
