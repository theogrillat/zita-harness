import { Node, type SourceFile } from "ts-morph";
import { productionFiles } from "../../code-scans/code.ts";
import { changedProductionFiles, excerpt } from "../evidence.ts";
import type { Candidate, JudgedCheck } from "../judge.ts";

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
  node: Node;
}

/** The functions a file declares at its top level, by declaration or by assignment. */
function topLevelFunctions(file: SourceFile): NamedFunction[] {
  const declared = file.getFunctions().flatMap((fn) => {
    const name = fn.getName();
    return name === undefined ? [] : [{ name, node: fn as Node }];
  });
  const assigned = file
    .getVariableDeclarations()
    .filter((variable) => {
      const value = variable.getInitializer();
      return value !== undefined && (Node.isArrowFunction(value) || Node.isFunctionExpression(value));
    })
    .map((variable) => ({ name: variable.getName(), node: variable as Node }));
  return [...declared, ...assigned];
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
      const path = code.pathOf(fn.node);
      const addedLine = repo.addedLines.some((added) => added.path === path && added.line === fn.node.getStartLineNumber());
      return addedLine && repo.readAtBase(path)?.includes(fn.name) !== true;
    };
    const added = changedProductionFiles(code, repo).flatMap(topLevelFunctions).filter(isNew);
    const existing = productionFiles(code)
      .flatMap(topLevelFunctions)
      .filter((fn) => !isNew(fn));
    return added.flatMap((fn): Candidate[] => {
      const [closest] = existing
        .map((other) => ({ other, score: similarity(fn.name, other.name) }))
        .filter(({ score }) => score >= limits["reuse-name-similarity-min"])
        .toSorted((first, second) => second.score - first.score);
      if (closest === undefined) return [];
      const otherPath = code.pathOf(closest.other.node);
      return [
        {
          summary: `${fn.name} is new, and ${closest.other.name} in ${otherPath} has a similar name`,
          criterion:
            "Reuse what exists. The first function is new; the second already existed. It is a violation when the new function does the same job as the existing one, so the new code could have called the existing function, perhaps after a small change to it. Similar names for different jobs are fine.",
          evidence: [excerpt(`New function, in ${code.pathOf(fn.node)}`, fn.node), excerpt(`Existing function, in ${otherPath}`, closest.other.node)].join("\n\n"),
          file: code.pathOf(fn.node),
          line: fn.node.getStartLineNumber(),
          fix: "design-doctrine › Reuse before you write",
        },
      ];
    });
  },
};
