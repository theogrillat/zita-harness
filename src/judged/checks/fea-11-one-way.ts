import { basename, extname } from "node:path";
import type { SourceFile } from "ts-morph";
import { type Code, productionFiles } from "../../code-scans/code.ts";
import { changedProductionFiles, codeSections, excerpt } from "../evidence.ts";
import type { Candidate, JudgedCheck } from "../judge.ts";
import { named } from "../../turn-end/findings.ts";

/** Roles that say where a file sits, not the part it plays inside its feature. */
const NOT_A_PART = new Set(["feature", "test"]);

/**
 * The part a file plays in its feature: its project, the roles it plays there
 * besides `feature`, and its kind of file. Null when it is in no feature, or
 * when it is domain code: a pure rule is its own thing, with no house way.
 */
function partOf(code: Code, path: string): string | null {
  const place = code.layout.placeOf(path);
  if (place.feature === null || !place.roles.has("feature") || place.roles.has("domain")) return null;
  const roles = [...place.roles].filter((role) => !NOT_A_PART.has(role)).sort();
  return JSON.stringify([place.project, roles, extname(path)]);
}

/** A file's name with its feature's name taken out: `chat-atoms.ts` in the chat feature is `-atoms.ts`. */
function shapeOf(path: string, feature: string): string {
  const words = feature.split(/[-_]+/).map((word) => word.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const name = new RegExp(words.join("[-_]?"), "gi");
  return basename(path).replaceAll(name, "");
}

/**
 * FEA-11: a changed feature file next to the files that play the same part in
 * other features, those with the same shape of name first. Whether it does a
 * recurring job a different way is for the judge, which also names the
 * section that fixes it.
 */
export const oneWayCheck: JudgedCheck = {
  id: "FEA-11",
  roles: ["feature"],
  candidates(code, repo, limits) {
    const production = productionFiles(code);
    return changedProductionFiles(code, repo).flatMap((file): Candidate[] => {
      const path = code.pathOf(file);
      const part = partOf(code, path);
      const feature = code.layout.placeOf(path).feature;
      if (part === null || feature === null) return [];
      const shape = shapeOf(path, feature);
      const siblings = production
        .map((other) => ({ other, otherPath: code.pathOf(other) }))
        .filter(({ otherPath }) => partOf(code, otherPath) === part && code.layout.placeOf(otherPath).feature !== feature)
        .map(({ other, otherPath }) => ({ other, same: shapeOf(otherPath, code.layout.placeOf(otherPath).feature ?? "") === shape }))
        .toSorted((first, second) => Number(second.same) - Number(first.same))
        .slice(0, limits["one-way-siblings-max"])
        .map(({ other }): SourceFile => other);
      if (siblings.length === 0) return [];
      const siblingPaths = siblings.map((sibling) => code.pathOf(sibling));
      return [
        {
          summary: `${path} plays the same part as ${siblingPaths.join(" and ")}`,
          criterion:
            "One way to do each job. The first file was just changed; the others play the same part in other features. It is a violation when the first file does a recurring job in a different way from the others, with no reason visible in the code: how it reads server data, shows loading and failure, maps failures to statuses, receives its dependencies, logs, or names and lays out its pieces. Different content is expected and fine; only a different way of doing the same job counts.",
          evidence: [
            excerpt(`Changed file, ${path}`, file),
            ...siblings.map((sibling) => excerpt(`Same part in another feature, ${code.pathOf(sibling)}`, sibling)),
          ].join("\n\n"),
          file: path,
          line: 1,
          // The file is judged against the part it plays, whichever siblings are shown.
          subject: named(part),
          // The judge names the section: a different way can be about dependencies, failures, data or names.
          sections: codeSections(),
          fix: "design-doctrine › Reuse before you write",
        },
      ];
    });
  },
};
