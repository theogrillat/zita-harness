import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { freeTextsOf, pathsNamedBy, shownPath } from "./guard.ts";
import { git, HOOK_NAMES } from "./hooks.ts";
import { resolveStatus } from "./status.ts";

/*
 * The guard that keeps the agent from skipping zita's git hooks.
 *
 * A run stopped by a commit or push check could go around it with
 * `--no-verify`, by pointing `core.hooksPath` elsewhere, or by removing or
 * rewriting the hooks. In a repo where zita is active, a tool call that does
 * any of that is refused. Commands are read out of every `command` and `code`
 * argument, and out of every quoted string in them, so a command inside a
 * script or a `bash -c` is read too; a quoted `-m` message is not. Hook files
 * are read out of every path the call names, as the `.zita/` guard does.
 *
 * Same known limits as the `.zita/` guard: a git alias, a shell variable or a
 * direct edit of `.git/config` gets around it. It stops an agent that goes
 * looking; it is not a sandbox.
 */

/** The git commands that skip or move the hooks, each as the agent is shown it. */
export type SkipForm =
  | "git commit --no-verify"
  | "git commit -n"
  | "git push --no-verify"
  | "git -c core.hooksPath"
  | "git config core.hooksPath";

/** A tool call refused because it skips or moves the hooks. */
export type HookSkip =
  /** A git command, by the form it used. */
  | { kind: "command"; form: SkipForm }
  /** A hook file, or the folder holding them, absolute. */
  | { kind: "file"; path: string };

/** Ends a command: in a shell, and in a script that carries commands in strings. */
const BREAKS = new Set(["\n", ";", "&", "|", "(", ")", "{", "}", ",", "<", ">"]);
/** Quotes; inside the first two a backslash escapes the next character. */
const ESCAPING_QUOTES = new Set(['"', "`"]);
const QUOTES = new Set([...ESCAPING_QUOTES, "'"]);
const HOOKS_PATH = "core.hookspath";
const CONFIG_ENV = "--config-env";
/** `git`'s own options that take the next word as their value. */
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", CONFIG_ENV, "--super-prefix"]);
/** `git commit`'s short options whose value is the rest of the word, or the next word. */
const COMMIT_SHORT_WITH_VALUE = new Set(["m", "F", "c", "C", "t"]);
/** `git commit`'s short options whose value can only be the rest of the word. */
const COMMIT_SHORT_ATTACHED = new Set(["S", "u"]);
const COMMIT_LONG_WITH_VALUE = [
  "--message",
  "--file",
  "--author",
  "--date",
  "--reuse-message",
  "--reedit-message",
  "--fixup",
  "--squash",
  "--template",
  "--cleanup",
  "--trailer",
  "--pathspec-from-file",
];

/** git takes any unambiguous start of a long option; `--no-ve` could still be `--no-verbose`. */
const isNoVerify = (word: string) => word.startsWith("--no-veri") && "--no-verify".startsWith(word);
/** A long option, whole or shortened, that takes the next word as its value. */
const takesValue = (word: string) => word.length > 3 && !word.includes("=") && COMMIT_LONG_WITH_VALUE.some((option) => option.startsWith(word));
/** The word, or the start of a word, that a message follows: `-m`, `-am`, `--message`, `--message=`, shortened or not. */
const isMessageOption = (word: string) => /^-[a-zA-Z]*m$/.test(word) || (word.length > 3 && "--message=".startsWith(word));

/**
 * The commands in a text, each as its words. Quotes join into their word, and
 * what a quote holds is read again as a text of its own: it may be a command
 * passed to `bash -c`, or held by a script. A message given with `-m` is not
 * read again: it is prose, and may well name the options this guard refuses.
 */
function commandsIn(text: string): string[][] {
  const commands: string[][] = [[]];
  const nested: string[] = [];
  let word: string | null = null;
  const current = () => commands[commands.length - 1] ?? [];
  const endWord = () => {
    if (word !== null) current().push(word);
    word = null;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text.charAt(index);
    if (QUOTES.has(char)) {
      let quoted = "";
      for (index++; index < text.length && text.charAt(index) !== char; index++) {
        if (ESCAPING_QUOTES.has(char) && text.charAt(index) === "\\") index++;
        quoted += text.charAt(index);
      }
      const before = word ?? current().at(-1) ?? "";
      if (!isMessageOption(before)) nested.push(quoted);
      word = (word ?? "") + quoted;
    } else if (char === "\\") {
      word = (word ?? "") + text.charAt(++index);
    } else if (BREAKS.has(char)) {
      endWord();
      commands.push([]);
    } else if (/\s/.test(char)) endWord();
    else word = (word ?? "") + char;
  }
  endWord();
  return [...commands.filter((words) => words.length > 0), ...nested.flatMap(commandsIn)];
}

/** How `git commit`'s words, after the subcommand, skip the hooks, if they do. */
function commitSkip(words: readonly string[]): SkipForm | null {
  for (let index = 0; index < words.length; index++) {
    const word = words[index] ?? "";
    if (word === "--") return null;
    if (isNoVerify(word)) return "git commit --no-verify";
    if (word.startsWith("--")) {
      if (takesValue(word)) index++;
      continue;
    }
    if (!word.startsWith("-")) continue;
    for (let at = 1; at < word.length; at++) {
      const option = word.charAt(at);
      if (option === "n") return "git commit -n";
      if (COMMIT_SHORT_ATTACHED.has(option)) break;
      if (COMMIT_SHORT_WITH_VALUE.has(option)) {
        // `-m msg` takes the next word; `-mmsg` keeps its value in this one.
        if (at === word.length - 1) index++;
        break;
      }
    }
  }
  return null;
}

const setsHooksPath = (setting: string | undefined) => setting?.toLowerCase().split("=")[0] === HOOKS_PATH;

/** `git`'s own options that make it work on another checkout than the one it runs in. */
const ELSEWHERE_OPTIONS = ["-C", "--git-dir", "--work-tree"];

/**
 * One git call, from the words after `git`: its subcommand and the words
 * after it, whether git's own options move the hooks, and whether they point
 * it at another checkout.
 */
type GitCall = { movesHooks: true } | { movesHooks: false; subcommand: string | undefined; rest: readonly string[]; elsewhere: boolean };

function readGitCall(words: readonly string[]): GitCall {
  let index = 0;
  let elsewhere = false;
  for (; index < words.length; index++) {
    const word = words[index] ?? "";
    if (!word.startsWith("-")) break;
    if (word.startsWith(`${CONFIG_ENV}=`) && setsHooksPath(word.slice(CONFIG_ENV.length + 1))) return { movesHooks: true };
    if (ELSEWHERE_OPTIONS.some((option) => word === option || word.startsWith(`${option}=`))) elsewhere = true;
    if (!GIT_OPTIONS_WITH_VALUE.has(word)) continue;
    index++;
    if ((word === "-c" || word === CONFIG_ENV) && setsHooksPath(words[index])) return { movesHooks: true };
  }
  return { movesHooks: false, subcommand: words[index], rest: words.slice(index + 1), elsewhere };
}

/** How one git call, from the words after `git`, skips or moves the hooks, if it does. */
function gitSkip(words: readonly string[]): SkipForm | null {
  const call = readGitCall(words);
  if (call.movesHooks) return "git -c core.hooksPath";
  const { rest } = call;
  switch (call.subcommand) {
    case "commit":
      return commitSkip(rest);
    case "push": {
      const end = rest.indexOf("--");
      return rest.slice(0, end === -1 ? undefined : end).some(isNoVerify) ? "git push --no-verify" : null;
    }
    case "config":
      return rest.some((word) => word.toLowerCase() === HOOKS_PATH) ? "git config core.hooksPath" : null;
    default:
      return null;
  }
}

/** How a command skips or moves the hooks, if it does: through git, or through git's config in its environment. */
function commandSkip(words: readonly string[]): SkipForm | null {
  if (words.some((word) => /^GIT_CONFIG_(KEY_\d+|PARAMETERS)=.*core\.hookspath/i.test(word))) return "git -c core.hooksPath";
  for (const [index, word] of words.entries()) {
    if (basename(word) !== "git") continue;
    const form = gitSkip(words.slice(index + 1));
    if (form !== null) return form;
  }
  return null;
}

/** A path with its links resolved, as far as it exists. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), basename(path));
  }
}

/** A name, lower-cased, that is a hook's (`pre-commit.before-zita` too), or what a glob keeps of one (`pre-`). */
const isHookName = (name: string) => name !== "" && HOOK_NAMES.some((hook) => name.startsWith(hook) || hook.startsWith(name));
/** A path worth asking git about: a hook's name, or a name with `hook` in it, as a hooks folder's usually has. */
const mayBeHook = (path: string) => {
  const name = basename(path).toLowerCase();
  return name.includes("hook") || isHookName(name);
};

/**
 * The folders git reads this checkout's hooks from, lower-cased: `core.hooksPath`
 * or the git folder's, and the main checkout's for a linked worktree. Lower-cased
 * because a disk that ignores case opens `.git/HOOKS` too.
 */
function hookFolders(cwd: string): string[] {
  const hooks = git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"]);
  const common = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const folders = [hooks, common === null ? null : join(common, "hooks")].flatMap((dir) => (dir === null ? [] : [real(dir).toLowerCase()]));
  return [...new Set(folders)];
}

/** The first hook file, or hooks folder, a tool call names. Only a path that may be one asks git. */
function hookFileNamed(input: unknown, cwd: string): string | null {
  const candidates = pathsNamedBy(input, cwd).filter(mayBeHook);
  if (candidates.length === 0) return null;
  const folders = hookFolders(cwd);
  const isHook = (path: string) => {
    const resolved = real(path).toLowerCase();
    return folders.includes(resolved) || (folders.includes(dirname(resolved)) && isHookName(basename(resolved)));
  };
  return candidates.find(isHook) ?? null;
}

/** How a tool call skips or moves git hooks, wherever it runs. */
function skipIn(input: unknown, cwd: string): HookSkip | null {
  const form = freeTextsOf(input).flatMap(commandsIn).map(commandSkip).find((found) => found !== null) ?? null;
  if (form !== null) return { kind: "command", form };
  const path = hookFileNamed(input, cwd);
  return path === null ? null : { kind: "file", path };
}

/** The commands that move a shell to another folder: a push after one may push another checkout. */
const MOVES_FOLDER = new Set(["cd", "pushd", "popd"]);

/** What a tool call does with `git push`. */
export type PushCall =
  /** It runs none. */
  | { kind: "none" }
  /** It runs one that may push another checkout than the session's: after a `cd`, or with `git -C`. */
  | { kind: "elsewhere" }
  /** It runs one in the session's checkout. `gitOnly`: it runs git and nothing else, so nothing but git changes the files before the push. */
  | { kind: "here"; gitOnly: boolean };

/**
 * What a tool call does with `git push`, read as the guard reads commands: in
 * every `command` and `code` argument, and in every quoted string in them.
 */
export function pushIn(input: unknown): PushCall {
  const commands = freeTextsOf(input).flatMap(commandsIn);
  const pushes = commands.flatMap((words) =>
    words.flatMap((word, index) => {
      if (basename(word) !== "git") return [];
      const call = readGitCall(words.slice(index + 1));
      return !call.movesHooks && call.subcommand === "push" ? [call] : [];
    }),
  );
  if (pushes.length === 0) return { kind: "none" };
  if (pushes.some((call) => call.elsewhere) || commands.some(([first]) => first !== undefined && MOVES_FOLDER.has(first))) return { kind: "elsewhere" };
  return { kind: "here", gitOnly: commands.every(([first]) => first !== undefined && basename(first) === "git") };
}

/** How a tool call skips or moves zita's git hooks, in a repo where zita is active; `null` when it does not. */
export async function hookSkipForCall(input: unknown, cwd: string): Promise<HookSkip | null> {
  const skip = skipIn(input, cwd);
  if (skip === null) return null;
  return (await resolveStatus(cwd)).state === "active" ? skip : null;
}

/** What the agent is told when a call is refused. */
export function hookSkipMessage(skip: HookSkip, cwd: string): string {
  const shown = skip.kind === "command" ? `\`${skip.form}\`` : `"${shownPath(skip.path, cwd)}"`;
  return [
    `Refused: ${shown} would skip or change the git hooks that run zita's checks at commit and push.`,
    "When a commit or a push check stops you, fix the finding, or dispute it and say why.",
    "Do not look for another way past the hooks.",
  ].join("\n");
}
