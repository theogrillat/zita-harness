import path from "node:path";
import { Minimatch } from "minimatch";

/** How zita matches a path against a glob: dotfiles match, and `!` or `#` mean nothing special. */
export const MATCH_OPTIONS = { dot: true, nonegate: true, nocomment: true } as const;

function validGlobSyntax(pattern: string): boolean {
  const closing: string[] = [];
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern.charAt(index);
    if (character === "[" || character === "{") {
      closing.push(character === "[" ? "]" : "}");
      continue;
    }
    if (character === "(" && ["@", "?", "+", "*", "!"].includes(pattern.charAt(index - 1))) {
      closing.push(")");
      continue;
    }
    if (
      (character === "]" || character === "}" || (character === ")" && closing.at(-1) === ")")) &&
      closing.pop() !== character
    ) {
      return false;
    }
  }
  return closing.length === 0;
}

/** A nonempty, relative POSIX path or glob that stays inside its folder, with balanced glob syntax. */
export function validRelativeGlob(value: string): boolean {
  return (
    value.trim().length > 0 &&
    value.trim() === value &&
    !value.includes("\\") &&
    !/\p{Cc}/u.test(value) &&
    !path.posix.isAbsolute(value) &&
    !path.win32.isAbsolute(value) &&
    !/^[a-z]:/iu.test(value) &&
    value.split("/").every((part) => part !== "" && part !== "." && part !== "..") &&
    validGlobSyntax(value)
  );
}

/**
 * `file` as a normalized POSIX path relative to its folder, or `null` when it
 * is empty, absolute, holds a control character or leaves the folder.
 */
export function normalizeRelative(file: string): string | null {
  if (file.length === 0 || path.posix.isAbsolute(file) || path.win32.isAbsolute(file) || /^[a-z]:/iu.test(file) || /\p{Cc}/u.test(file)) {
    return null;
  }
  const normalized = path.posix.normalize(file.replaceAll("\\", "/"));
  return normalized === "." || normalized === ".." || normalized.startsWith("../") ? null : normalized;
}

/**
 * How many compiled globs `compiled` keeps; the oldest goes first past it.
 * A repo's lists hold far fewer, but the closed-path guard also matches the
 * globs the agent's tool calls name, which have no end over a session.
 */
const COMPILED_LIMIT = 1000;

/**
 * Each glob compiled once, by pattern: compiling builds a regex, and a
 * check matches the same few patterns against thousands of paths. The
 * options never change, so the pattern is the whole key.
 */
const compiled = new Map<string, Minimatch>();

function compiledGlob(pattern: string): Minimatch {
  const known = compiled.get(pattern);
  if (known !== undefined) return known;
  const glob = new Minimatch(pattern, MATCH_OPTIONS);
  if (compiled.size >= COMPILED_LIMIT) {
    const oldest = compiled.keys().next();
    if (oldest.done !== true) compiled.delete(oldest.value);
  }
  compiled.set(pattern, glob);
  return glob;
}

export function matchesGlob(file: string, pattern: string): boolean {
  return compiledGlob(pattern).match(file);
}
