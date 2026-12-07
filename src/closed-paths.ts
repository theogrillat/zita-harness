import { realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { CONFIG_FILE, type ZitaConfig } from "./config.ts";
import { matchesGlob, validRelativeGlob } from "./globs.ts";
import { globsNamedBy, pathsNamedBy, shownPath } from "./guard.ts";
import { findSkill } from "./skills.ts";

/*
 * The repo's own agent rules that a zita session closes to the agent.
 *
 * A repo that adopts zita usually has rule files, learnings logs or skills of
 * its own that zita's skills replace. Teammates without zita still use them,
 * so they stay in the repo; a zita session refuses the agent's tool calls on
 * them, as it refuses `.zita/`. zita names no file: the list is the repo's,
 * `closed` in `.zita/zita.json`, written by `align-harness`.
 */

/** The zita skill that replaces a closed path, so the refusal can say what to follow instead. */
export interface Replacement {
  name: string;
  /** Only a person starts it: the agent is never told to load it. */
  personOnly: boolean;
}

/** One closed path or glob, relative to the folder holding `.zita/`. */
export interface ClosedPath {
  glob: string;
  replacedBy: Replacement | null;
}

/** An entry of `closed` that is ignored, or kept with less than it says. */
export interface ClosedFlag {
  /** `closed`, or `closed[<index>]`. */
  where: string;
  problem: string;
}

/** The closed list of a repo, as zita reads it from `.zita/zita.json`. */
export interface ClosedList {
  /** The folder holding `.zita/`: the globs are relative to it. */
  base: string;
  file: string;
  paths: readonly ClosedPath[];
  flags: readonly ClosedFlag[];
}

const DESCRIBED = "a path or glob relative to the folder holding .zita/, or { \"path\": <that>, \"skill\": <a zita skill> }";

function readGlob(value: unknown, where: string, flags: ClosedFlag[]): string | null {
  if (typeof value !== "string" || !validRelativeGlob(value)) {
    flags.push({ where, problem: `${JSON.stringify(value) ?? String(value)} is not ${DESCRIBED}; ignored` });
    return null;
  }
  return value;
}

function readEntry(value: unknown, where: string, flags: ClosedFlag[]): ClosedPath | null {
  if (typeof value === "string") {
    const glob = readGlob(value, where, flags);
    return glob === null ? null : { glob, replacedBy: null };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    readGlob(value, where, flags);
    return null;
  }
  const { path, skill, ...extra } = value as Record<string, unknown>;
  const glob = readGlob(path, `${where}.path`, flags);
  if (glob === null) return null;
  // A typo in a key never reopens the path: the key is ignored, the path stays closed.
  const keys = Object.keys(extra);
  if (keys.length > 0) flags.push({ where, problem: `has unknown key${keys.length === 1 ? "" : "s"} ${keys.join(", ")}, ignored; ${glob} stays closed` });
  if (skill === undefined) return { glob, replacedBy: null };
  const known = typeof skill === "string" ? findSkill(skill) : undefined;
  if (known === undefined) {
    flags.push({ where: `${where}.skill`, problem: `${JSON.stringify(skill) ?? String(skill)} is not a zita skill; ${glob} stays closed, and its refusal names no skill` });
    return { glob, replacedBy: null };
  }
  return { glob, replacedBy: { name: known.name, personOnly: known.personOnly === true } };
}

/** Reads the `closed` value of `.zita/zita.json`. Never throws: what cannot be read is flagged and ignored. */
export function parseClosed(value: unknown): { paths: ClosedPath[]; flags: ClosedFlag[] } {
  const flags: ClosedFlag[] = [];
  if (value === undefined) return { paths: [], flags };
  if (!Array.isArray(value)) {
    flags.push({ where: "closed", problem: "is not a list; ignored, so nothing beyond .zita/ is closed" });
    return { paths: [], flags };
  }
  const paths = value.flatMap((entry, index) => {
    const read = readEntry(entry, `closed[${String(index)}]`, flags);
    return read === null ? [] : [read];
  });
  return { paths, flags };
}

/** The closed list of the repo whose `.zita/` is `zitaDir`, from its config. */
export function closedList(zitaDir: string, config: Pick<ZitaConfig, "closed">): ClosedList {
  return { base: dirname(zitaDir), file: join(zitaDir, CONFIG_FILE), ...parseClosed(config.closed) };
}

function realOrSame(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

const posix = (path: string) => path.split(sep).join("/");

/**
 * The absolute globs a closed path is matched with, in lower case: from the
 * folder holding `.zita/`, and from where its folder really is when that is
 * a link. A glob ending in `/**` closes its folder too, so `ls docs/rules` is
 * refused like what it holds.
 */
function absoluteGlobs(base: string, glob: string): string[] {
  const wildcard = glob.search(/[*?{[]/);
  const cut = wildcard === -1 ? glob.length : glob.lastIndexOf("/", wildcard) + 1;
  const literal = join(base, glob.slice(0, cut));
  const rest = glob.slice(cut);
  const roots = [...new Set([literal, realOrSame(literal)])].map((root) => posix(root).replace(/\/$/, ""));
  const forms = glob.endsWith("/**") ? [rest, rest.slice(0, -3)] : [rest];
  return roots.flatMap((root) => forms.map((form) => (form === "" ? root : `${root}/${form}`).toLowerCase()));
}

/** A closed path, ready to match absolute paths against. */
interface Matcher {
  closed: ClosedPath;
  globs: string[];
}

const matchersOf = (list: ClosedList): Matcher[] => list.paths.map((closed) => ({ closed, globs: absoluteGlobs(list.base, closed.glob) }));

/**
 * The closed path an absolute path falls under, itself or through one of its
 * folders. Matched without regard to case, as a case-insensitive disk opens it.
 */
function closedPathOf(path: string, matchers: readonly Matcher[]): ClosedPath | null {
  const parts = posix(path).toLowerCase().split("/");
  for (let length = parts.length; length > 1; length--) {
    const candidate = parts.slice(0, length).join("/");
    const found = matchers.find((matcher) => matcher.globs.some((glob) => matchesGlob(candidate, glob)));
    if (found !== undefined) return found.closed;
  }
  return null;
}

/**
 * The closed path a glob the call names can reach: `docs/rules/*` reaches
 * `docs/rules/backend.md`, and `docs/rules/b*.md` reaches `docs/rules/*.md`.
 * Read without the disk, so it errs toward refusing.
 */
function closedPathReachedBy(glob: string, matchers: readonly Matcher[]): ClosedPath | null {
  const lower = glob.toLowerCase();
  const reaches = (closed: string) => matchesGlob(closed, lower) || matchesGlob(lower, closed);
  return matchers.find((matcher) => matcher.globs.some(reaches))?.closed ?? null;
}

/** A tool call refused because it names a closed path. */
export interface ClosedRefusal {
  /** The path the call names, absolute. */
  path: string;
  closed: ClosedPath;
}

/** The first closed path a tool call names, in its arguments or its command words, if any. Through symlinks too. */
export function closedRefusalForCall(input: unknown, cwd: string, list: ClosedList): ClosedRefusal | null {
  if (list.paths.length === 0) return null;
  const matchers = matchersOf(list);
  for (const path of pathsNamedBy(input, cwd)) {
    const closed = closedPathOf(path, matchers) ?? closedPathOf(realOrSame(path), matchers);
    if (closed !== null) return { path, closed };
  }
  for (const glob of globsNamedBy(input, cwd)) {
    const closed = closedPathReachedBy(glob, matchers);
    if (closed !== null) return { path: glob, closed };
  }
  return null;
}

/** What the agent is told when a call on a closed path is refused. */
export function closedRefusalMessage(refusal: ClosedRefusal, cwd: string): string {
  const skill = refusal.closed.replacedBy;
  const instead =
    skill === null
      ? ["Follow the zita skills you were given instead."]
      : skill.personOnly
        ? [`zita's skill ${skill.name} replaces it, and only a person starts that one.`, "Follow the zita skills you were given instead."]
        : [`Load zita's skill ${skill.name} and follow it instead.`];
  return [
    `Refused: "${shownPath(refusal.path, cwd)}" is closed in zita sessions: this repo replaced it with zita's skills.`,
    ...instead,
    "Do not look for another way to read it.",
  ].join("\n");
}

/** The one line the agent is given at session start while the list is not empty, or null. */
export function closedNotice(list: ClosedList): string | null {
  if (list.paths.length === 0) return null;
  return [
    `This repo closes these paths to zita sessions: ${list.paths.map((path) => path.glob).join(", ")}.`,
    "zita's skills replace them, and zita refuses tool calls on them.",
    "The repo's instruction file may still tell you to read them: do not; follow zita's skills instead.",
  ].join(" ");
}

/** The tag of the system prompt section that carries the notice. */
export const CLOSED_SECTION = "zita_closed_paths";

function describeFlag(flag: ClosedFlag): string {
  return `${flag.where} ${flag.problem}`;
}

/** The one warning at session start when an entry of `closed` is flagged, or null. For the developer only. */
export function closedWarning(list: ClosedList): string | null {
  const count = list.flags.length;
  if (count === 0) return null;
  return `zita: ${list.file}: ${String(count)} flagged in "closed": an invalid entry is ignored, an unknown key or skill is dropped and its path stays closed. /zita status lists them.`;
}

/** What `/zita status` shows of the list: each closed path, how many of `files` it matches, and the flags. */
export function describeClosed(list: ClosedList, files: readonly string[]): { text: string; flagged: boolean } {
  if (list.paths.length === 0 && list.flags.length === 0) {
    return { text: `Closed to the agent: .zita/ only. ${list.file} lists no other path under "closed".`, flagged: false };
  }
  let flagged = list.flags.length > 0;
  const lines = [`Closed to the agent in zita sessions, besides .zita/ (opened with it), from ${list.file}:`];
  for (const path of list.paths) {
    const matchers = [{ closed: path, globs: absoluteGlobs(list.base, path.glob) }];
    const count = files.filter((file) => closedPathOf(join(list.base, file), matchers) !== null).length;
    const replaced =
      path.replacedBy === null ? "" : `, replaced by skill ${path.replacedBy.name}${path.replacedBy.personOnly ? " (only a person starts it)" : ""}`;
    if (count === 0) flagged = true;
    lines.push(`- ${count === 0 ? "! " : ""}${path.glob}: ${count === 0 ? "no file matches" : `${String(count)} file${count === 1 ? "" : "s"}`}${replaced}`);
  }
  for (const flag of list.flags) lines.push(`- ! ${describeFlag(flag)}`);
  return { text: lines.join("\n"), flagged };
}
