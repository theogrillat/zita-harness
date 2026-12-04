import { createHash } from "node:crypto";

/** One place a rule matched, as opengrep reports it: only its file matters here. */
export interface Match {
  path: string;
}

/** What the last run over one tree left: each file's text hash, and each file's matches. */
interface Memory<M extends Match> {
  hashes: Map<string, string>;
  matches: Map<string, M[]>;
}

/**
 * Past this many changed files a whole scan is run: one pattern per file on
 * the command line stops paying for itself, and a checkout switch changes
 * most files anyway.
 */
export const MOST_INCLUDED = 200;

/**
 * Files whose change can change which other files opengrep scans: an ignore
 * file. A change to one of them scans the whole tree again.
 */
const IGNORE_FILES = new Set([".gitignore", ".semgrepignore"]);

const memories = new Map<string, Memory<Match>>();

const hashOf = (text: string): string => createHash("sha1").update(text).digest("hex");

/** A path as an opengrep `--include` pattern: anchored at the scan's folder, with glob characters escaped (Next.js routes have `[id]`). */
export function includePattern(path: string): string {
  return `/${path.replace(/[[\]*?{}\\]/g, "\\$&")}`;
}

/** The matches by file: `paths` lose what they had, then take what `results` report. */
function remember<M extends Match>(matches: Map<string, M[]>, paths: Iterable<string>, results: readonly M[]): void {
  for (const path of paths) matches.delete(path);
  for (const match of results) {
    const known = matches.get(match.path);
    if (known === undefined) matches.set(match.path, [match]);
    else known.push(match);
  }
}

/**
 * opengrep's matches over the whole tree, rescanning only the files whose
 * text changed since the last run with the same `key` in this process: each
 * rule reads one file, so a file's matches change only with its text. The
 * rescan names the changed files with `--include` over the same folders, so
 * opengrep still decides which of them it scans, by its ignore files and its
 * languages, as a whole scan does.
 *
 * `files` are the tree's files the scan can reach and `read` gives their
 * text. `scan` runs opengrep: over the whole tree when it gets no patterns,
 * else only on the files the patterns name. A scan that fails throws, and the
 * memory stays as the last run that worked left it.
 */
export async function scanWithMemory<M extends Match>(
  key: string,
  files: readonly string[],
  read: (path: string) => string | null,
  scan: (include: readonly string[] | null) => Promise<readonly M[]>,
): Promise<M[]> {
  const hashes = new Map<string, string>();
  for (const path of files) {
    const text = read(path);
    if (text !== null) hashes.set(path, hashOf(text));
  }
  const known = memories.get(key) as Memory<M> | undefined;
  const changed = [...hashes].filter(([path, hash]) => known?.hashes.get(path) !== hash).map(([path]) => path);
  const gone = known === undefined ? [] : [...known.hashes.keys()].filter((path) => !hashes.has(path));
  const whole = known === undefined || changed.length > MOST_INCLUDED || [...changed, ...gone].some((path) => IGNORE_FILES.has(path.split("/").at(-1) ?? ""));

  const matches = whole ? new Map<string, M[]>() : known.matches;
  if (whole) remember(matches, [], await scan(null));
  else if (changed.length > 0) remember(matches, changed, await scan(changed.map(includePattern)));
  for (const path of gone) matches.delete(path);
  memories.set(key, { hashes, matches } as Memory<Match>);
  return [...matches.keys()].toSorted().flatMap((path) => matches.get(path) ?? []);
}
