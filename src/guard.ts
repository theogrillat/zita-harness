import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { ZITA_DIR } from "./locate.ts";

/*
 * The guard that keeps the agent out of `.zita/`.
 *
 * Brought in from pi-off-limits (same author, MIT). The path reading is
 * unchanged: every path argument of every tool, and every word of a command
 * or a script. What changed: there is no config file of its own, and the
 * refusal carries zita's own message. The paths a repo closes besides
 * `.zita/` (`closed-paths.ts`) are read from calls with the same reading.
 *
 * Known limits, kept on purpose: a search over the whole repo still shows
 * matching lines, and a command can be written to get around this. It stops
 * an agent that goes looking; it is not a sandbox.
 */

/** A tool call refused because it names a path under `.zita/`. */
export interface Refusal {
  /** The path the call names, absolute. */
  path: string;
  /** The `.zita/` directory it falls under. */
  zitaDir: string;
}

/** Arguments that hold free text in which a path can appear: a shell command, a script. */
const FREE_TEXT_KEYS = new Set(["command", "code"]);
/** Arguments that name what to leave out, so a path there is not being read. */
const IGNORED_KEYS = new Set(["exclude"]);
/** Arguments that hold a path: `path`, `paths`, `file`, `filePath`, `cwd`, `analysisRoot`... */
const PATH_KEY = /path|file|cwd|dir|root/i;
/** Everything that cannot be part of a path written in a command or a script. */
const TOKEN_BREAK = /[\s;|&()<>"'`=,:${}[\]]+/;
const GLOB_START = /[*?{[]/;

/** The part of a path or glob before its first wildcard: `a/b/**` names `a/b/`. */
function beforeWildcard(pathOrGlob: string): string {
  const wildcard = pathOrGlob.search(GLOB_START);
  return wildcard === -1 ? pathOrGlob : pathOrGlob.slice(0, wildcard);
}

function absolute(pathOrGlob: string, cwd: string): string {
  const literal = beforeWildcard(pathOrGlob.trim());
  const expanded = literal === "~" || literal.startsWith("~/") ? join(homedir(), literal.slice(1)) : literal;
  return resolve(cwd, expanded);
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * Every path a command or a script could mean. Each word is read as a path,
 * from the working directory and from every folder the text moves into with
 * `cd`, since `cd project && cat tools/x` names `project/tools/x`.
 */
function wordsInFreeText(text: string, cwd: string): NamedWord[] {
  const words = text.split(TOKEN_BREAK).filter((word) => word !== "");
  const folders = [cwd];
  words.forEach((word, index) => {
    if (words[index - 1] === "cd") folders.push(absolute(word, folders[folders.length - 1] ?? cwd));
  });
  return words.flatMap((word) => folders.map((folder) => ({ word, folder })));
}

/** A path, glob or command word a tool call names, with the folder it is read from. */
interface NamedWord {
  word: string;
  folder: string;
}

/** Every path argument and command word of a tool call, each with the folder it is read from. */
function wordsNamedBy(input: unknown, cwd: string): NamedWord[] {
  if (typeof input !== "object" || input === null) return [];
  return Object.entries(input).flatMap(([key, value]): NamedWord[] => {
    if (IGNORED_KEYS.has(key)) return [];
    if (FREE_TEXT_KEYS.has(key)) return strings(value).flatMap((text) => wordsInFreeText(text, cwd));
    if (PATH_KEY.test(key)) return strings(value).map((word) => ({ word, folder: cwd }));
    // Nested arguments, such as a list of tasks that each carry a `cwd`.
    return (Array.isArray(value) ? value : [value]).flatMap((nested) =>
      typeof nested === "object" && nested !== null ? wordsNamedBy(nested, cwd) : [],
    );
  });
}

/** Every command and script a tool call carries, nested arguments included. */
export function freeTextsOf(input: unknown): string[] {
  if (typeof input !== "object" || input === null) return [];
  return Object.entries(input).flatMap(([key, value]): string[] => {
    if (FREE_TEXT_KEYS.has(key)) return strings(value);
    return (Array.isArray(value) ? value : [value]).flatMap((nested) => freeTextsOf(nested));
  });
}

/** Every absolute path the arguments of a tool call name, whatever the tool. */
export function pathsNamedBy(input: unknown, cwd: string): string[] {
  return [...new Set(wordsNamedBy(input, cwd).map(({ word, folder }) => absolute(word, folder)))];
}

/**
 * Every glob the arguments of a tool call name, as an absolute glob: the
 * words that hold a wildcard, such as `docs/*.md` in `cat docs/*.md`, read
 * from their folder as `pathsNamedBy` reads a path.
 */
export function globsNamedBy(input: unknown, cwd: string): string[] {
  const globs = wordsNamedBy(input, cwd).flatMap(({ word, folder }) => {
    const trimmed = word.trim();
    const wildcard = trimmed.search(GLOB_START);
    if (wildcard === -1) return [];
    // The folder part before the wildcard is a path; what follows stays a glob.
    const cut = trimmed.lastIndexOf("/", wildcard) + 1;
    const literal = trimmed.slice(0, cut);
    const expanded = literal === "~/" || literal.startsWith("~/") ? join(homedir(), literal.slice(1)) : literal;
    return [`${resolve(folder, expanded).split(sep).join("/")}/${trimmed.slice(cut)}`.replace(/^\/\//, "/")];
  });
  return [...new Set(globs)];
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The existing `.zita/` directory an absolute path is in, or is, or `null`.
 * Matched without regard to case, since `.ZITA/` opens the same folder on a
 * case-insensitive disk. A `.zita` that does not exist holds nothing to hide.
 */
function zitaDirOf(path: string): string | null {
  const parts = path.split(sep);
  for (let index = 1; index < parts.length; index++) {
    if (parts[index]?.toLowerCase() !== ZITA_DIR) continue;
    const candidate = parts.slice(0, index + 1).join(sep) || sep;
    if (isDirectory(candidate)) return candidate;
  }
  return null;
}

/** The `.zita/` a path is under, through symlinks too. */
function closedDirOf(path: string): string | null {
  const direct = zitaDirOf(path);
  if (direct !== null) return direct;
  try {
    const real = realpathSync(path);
    return real === path ? null : zitaDirOf(real);
  } catch {
    return null;
  }
}

/** The first path under `.zita/` a tool call names, if any. */
export function refusalForCall(input: unknown, cwd: string): Refusal | null {
  for (const path of pathsNamedBy(input, cwd)) {
    const zitaDir = closedDirOf(path);
    if (zitaDir !== null) return { path, zitaDir };
  }
  return null;
}

/** An absolute path as the agent is shown it: from `cwd` when it is under it, whole otherwise. */
export function shownPath(path: string, cwd: string): string {
  const shown = relative(cwd, path);
  return shown === "" || shown.startsWith("..") || isAbsolute(shown) ? path : shown;
}

/** What the agent is told when a call is refused. */
export function refusalMessage(refusal: Refusal, cwd: string): string {
  const path = shownPath(refusal.path, cwd);
  return [
    `Refused: "${path}" is inside .zita/, which zita keeps closed to the agent.`,
    "Work from the skills, not from the checks: load the skill the finding names and follow it.",
    "If a finding looks wrong, dispute it and say why.",
    "Do not look for another way into .zita/.",
  ].join("\n");
}
