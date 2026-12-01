import { type ModelFile, productionModel } from "../../code-scans/model.ts";
import { excerptOf } from "../evidence.ts";
import type { Candidate, JudgedCheck } from "../judge.ts";
import { named } from "../../turn-end/findings.ts";

/** Words too common in function names to say anything about what a function does. */
const COMMON_WORDS = new Set([
  "a",
  "an",
  "and",
  "by",
  "create",
  "for",
  "from",
  "get",
  "in",
  "is",
  "make",
  "of",
  "on",
  "or",
  "set",
  "the",
  "to",
  "use",
  "with",
]);

interface NamedFunction {
  name: string;
  path: string;
  line: number;
  text: string;
}

/** The functions a file declares at its top level, by definition or by assignment. */
function topLevelFunctions(file: ModelFile): NamedFunction[] {
  return file.functions.flatMap((fn) => (fn.name === null || fn.topLevel === null ? [] : [{ name: fn.name, path: file.path, ...fn.topLevel }]));
}

/** The words of a camelCase or snake_case name that carry meaning. */
function wordsOf(name: string): Set<string> {
  return new Set(
    name
      .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word !== "" && !COMMON_WORDS.has(word)),
  );
}

/** The share of the words of two names that both have. */
export function similarity(first: string, second: string): number {
  const firstWords = wordsOf(first);
  const secondWords = wordsOf(second);
  const shared = [...firstWords].filter((word) => secondWords.has(word));
  const all = new Set([...firstWords, ...secondWords]);
  return all.size === 0 ? 0 : shared.length / all.size;
}

/**
 * SIM-6: for each function a change adds, the existing function with the most
 * similar name. Whether the new one repeats the old one is for the judge.
 */
export const reuseWhatExistsCheck: JudgedCheck = {
  id: "SIM-6",
  roles: [],
  candidates(code, repo, limits) {
    const isNew = (fn: NamedFunction): boolean => {
      const addedLine = repo.addedLines.some((added) => added.path === fn.path && added.line === fn.line);
      return addedLine && repo.readAtBase(fn.path)?.includes(fn.name) !== true;
    };
    const changed = new Set(repo.changedFiles.filter((file) => file.kind !== "deleted").map((file) => file.path));
    const production = productionModel(code);
    const added = production
      .filter((file) => changed.has(file.path))
      .flatMap(topLevelFunctions)
      .filter(isNew);
    const existing = production
      .flatMap(topLevelFunctions)
      .filter((fn) => !isNew(fn));
    return added.flatMap((fn): Candidate[] => {
      const [closest] = existing
        .map((other) => ({ other, score: similarity(fn.name, other.name) }))
        .filter(({ score }) => score >= limits["reuse-name-similarity-min"])
        .toSorted((first, second) => second.score - first.score);
      if (closest === undefined) return [];
      const otherPath = closest.other.path;
      return [
        {
          summary: `${fn.name} is new, and ${closest.other.name} in ${otherPath} has a similar name`,
          criterion:
            "Reuse what exists. The first function is new; the second already existed. It is a violation when the new function does the same job as the existing one, so the new code could have called the existing function, perhaps after a small change to it. Similar names for different jobs are fine.",
          evidence: [excerptOf(`New function, in ${fn.path}`, fn.text), excerptOf(`Existing function, in ${otherPath}`, closest.other.text)].join("\n\n"),
          file: fn.path,
          line: fn.line,
          subject: named(fn.name, otherPath, closest.other.name),
          fix: "design-doctrine › Reuse before you write",
        },
      ];
    });
  },
};
