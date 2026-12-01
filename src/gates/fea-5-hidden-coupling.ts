import type { Code } from "../code-scans/code.ts";
import { named, type Found } from "../turn-end/findings.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Thresholds } from "../thresholds.ts";
import { commitsTouching, type History, type HistoryGate } from "./history.ts";

/** Each file, with the files it imports or re-exports from. */
function importsByFile(code: Code): Map<string, Set<string>> {
  return new Map(
    code.files.map((file) => [
      code.pathOf(file),
      new Set(
        [...file.getImportDeclarations(), ...file.getExportDeclarations()]
          .map((declaration) => declaration.getModuleSpecifierSourceFile())
          .filter((imported) => imported !== undefined)
          .map((imported) => code.pathOf(imported)),
      ),
    ]),
  );
}

/** How many of the given commits touched each other file. */
function sharedCommits(commits: readonly { files: readonly string[] }[], path: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const other of commits.flatMap((commit) => commit.files)) if (other !== path) counts.set(other, (counts.get(other) ?? 0) + 1);
  return counts;
}

/**
 * FEA-5: files that keep changing together with no import between them share
 * a rule nobody wrote down. This reports a changed file whose usual partner
 * was left alone. Only files the scans judge are compared: TypeScript that
 * plays a role. A commit wider than `commit-files-max` is a rename or a
 * reformat, which ties every file to every other, and is left out.
 */
function run(history: History, code: Code, repo: Repo, limits: Thresholds): Found[] {
  const judged = new Set(code.files.map((file) => code.pathOf(file)));
  const changed = new Set(repo.changedFiles.map((file) => file.path));
  const imports = importsByFile(code);
  const linked = (first: string, second: string): boolean => imports.get(first)?.has(second) === true || imports.get(second)?.has(first) === true;
  const focused: History = { ...history, commits: history.commits.filter((commit) => commit.files.length <= limits["commit-files-max"]) };
  return [...changed]
    .filter((path) => judged.has(path))
    .flatMap((path) => {
      const own = commitsTouching(focused, path);
      return [...sharedCommits(own, path)]
        .filter(
          ([other, shared]) =>
            shared >= limits["coupled-commits-min"] && shared / own.length >= limits["coupled-commits-share-min"] && !changed.has(other) && judged.has(other) && !linked(path, other),
        )
        .map(([other, shared]) => ({
          blocking: false,
          subject: named(path, other),
          message: `${String(shared)} of the ${String(own.length)} commits that changed this file also changed ${other}, which this change leaves alone. No import links the two, so what ties them is written down nowhere: check ${other}, then give the shared rule one home`,
          file: path,
          fix: "feature-slices › Nothing reaches in",
        }));
    });
}

export const hiddenCouplingGate: HistoryGate = { id: "FEA-5", roles: [], run };
