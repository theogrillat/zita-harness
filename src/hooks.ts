/**
 * The git hooks an older zita installed, and their removal.
 *
 * zita used to install a pre-commit and a pre-push hook in the checkout's own
 * git folder, each calling `zita check commit|push`. zita no longer checks at
 * commit or push, and that command is gone: an old hook would fail and refuse
 * every commit. So a session start removes them, and `zita hooks uninstall`
 * does the same for a checkout no session opens. A hook that was there before
 * zita's was kept beside it, renamed; removing zita's puts it back as it was.
 * A hook without zita's marker is never touched.
 */
import { spawnSync } from "node:child_process";
import { lstat, readFile, rename, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join, sep } from "node:path";

/** The line that marks a hook as zita's. A hook without it is never touched. */
export const HOOK_MARKER = "# zita-hook";
/** Where a hook that was there before zita's waited while zita's was installed. */
const KEPT_SUFFIX = ".before-zita";

/** The hooks an older zita installed. */
export const HOOK_NAMES = ["pre-commit", "pre-push"] as const;
type HookName = (typeof HOOK_NAMES)[number];

export interface Output {
  out: (text: string) => void;
  err: (text: string) => void;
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
 * The folder git reads this checkout's hooks from, or why zita leaves it
 * alone: it must be inside the checkout's git folder, where zita installed
 * its hooks, so that nothing tracked and no other repo is touched.
 */
function hooksDir(cwd: string): { dir: string } | { problem: string } {
  const dir = git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"]);
  const gitDirs = ["--git-dir", "--git-common-dir"].flatMap((flag) => git(cwd, ["rev-parse", "--path-format=absolute", flag]) ?? []);
  if (dir === null || gitDirs.length === 0) return { problem: `${cwd} is not inside a git repo.` };
  const resolved = real(dir);
  if (gitDirs.some((gitDir) => isInside(resolved, real(gitDir)))) return { dir };
  return {
    problem: `git reads this checkout's hooks from ${dir} (core.hooksPath), outside its git folder. zita only ever installed into the git folder, so it has nothing to remove there.`,
  };
}

/** Whose a hook file is: none there, zita's, or another's. */
type HookKind = "none" | "zita" | "other";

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

/** What removing zita's hooks did to one of them. */
export type HookRemoval =
  /** zita's hook was there and is gone; `restored` when the hook it kept is back in its place. */
  | { name: HookName; kind: "removed"; restored: boolean }
  /** No zita hook, but the hook an older install kept was left beside none: it is back in its place. */
  | { name: HookName; kind: "restored" }
  /** Another's hook is there, left as it is; `keptLeft` when a kept hook sits beside it too. */
  | { name: HookName; kind: "not-zita"; path: string; keptLeft: string | null }
  /** Nothing of zita's there. */
  | { name: HookName; kind: "none" };

/** What removing zita's hooks from a checkout did, or why zita did not look. */
export type HooksRemoval = { state: "done"; dir: string; hooks: HookRemoval[] } | { state: "unusable"; problem: string };

/** Removes zita's hooks from the checkout at `cwd` and puts back the ones they kept. Never touches a hook that is not zita's. */
export async function removeHooks(cwd: string): Promise<HooksRemoval> {
  const found = hooksDir(cwd);
  if ("problem" in found) return { state: "unusable", problem: found.problem };
  const hooks: HookRemoval[] = [];
  for (const name of HOOK_NAMES) {
    const path = join(found.dir, name);
    const kept = `${path}${KEPT_SUFFIX}`;
    const current = await kind(path);
    const hasKept = (await kind(kept)) !== "none";
    if (current === "other") {
      hooks.push({ name, kind: "not-zita", path, keptLeft: hasKept ? kept : null });
      continue;
    }
    if (current === "zita") await rm(path);
    if (hasKept) await rename(kept, path);
    if (current === "zita") hooks.push({ name, kind: "removed", restored: hasKept });
    else hooks.push(hasKept ? { name, kind: "restored" } : { name, kind: "none" });
  }
  return { state: "done", dir: found.dir, hooks };
}

/** One line per hook, as `zita hooks uninstall` prints it. */
function describeRemoval(hook: HookRemoval): string {
  switch (hook.kind) {
    case "removed":
      return hook.restored ? `${hook.name}: removed zita's hook and put back the hook that was there before.` : `${hook.name}: removed zita's hook.`;
    case "restored":
      return `${hook.name}: put back the hook that was there before.`;
    case "not-zita":
      return `${hook.name}: ${hook.path} is not zita's; left as it is.${hook.keptLeft === null ? "" : ` ${hook.keptLeft} is left too.`}`;
    case "none":
      return `${hook.name}: no zita hook installed.`;
  }
}

/** `zita hooks uninstall`: removes zita's hooks and puts back the ones they kept. Returns the exit code. */
export async function uninstallHooks(cwd: string, { out, err }: Output): Promise<number> {
  const removal = await removeHooks(cwd);
  if (removal.state === "unusable") {
    err(`${removal.problem} No hook removed.`);
    return 1;
  }
  for (const hook of removal.hooks) out(describeRemoval(hook));
  return 0;
}

const names = (hooks: readonly HookRemoval[]) => hooks.map((hook) => hook.name).join(" and ");

/**
 * The one line a session start says when it removed zita's hooks or put a
 * kept one back, or `null` when it changed nothing.
 */
export function describeHooksRemoved(removal: HooksRemoval): string | null {
  if (removal.state === "unusable") return null;
  const removed = removal.hooks.filter((hook) => hook.kind === "removed");
  const restored = removal.hooks.filter((hook) => (hook.kind === "removed" && hook.restored) || hook.kind === "restored");
  if (removed.length === 0 && restored.length === 0) return null;
  const parts = [
    ...(removed.length === 0 ? [] : [`removed its old ${names(removed)} ${removed.length === 1 ? "hook" : "hooks"} from ${removal.dir}`]),
    ...(restored.length === 0 ? [] : [`put back the ${names(restored)} ${restored.length === 1 ? "hook" : "hooks"} that ${restored.length === 1 ? "was" : "were"} there before`]),
  ];
  return `zita: ${parts.join(", and ")}. zita no longer checks at commit or push.`;
}
