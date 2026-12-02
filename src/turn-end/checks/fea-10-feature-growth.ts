import { measured, type GitCheck } from "../findings.ts";
import type { Layout } from "../layout.ts";

const PERCENT = 100;

function featureLines(layout: Layout, feature: string, files: readonly string[], read: (path: string) => string | null): number {
  return files
    .filter((path) => {
      const placement = layout.placeOf(path);
      return placement.roles.has("feature") && !placement.roles.has("test") && placement.feature === feature;
    })
    .reduce((sum, path) => sum + (read(path)?.split("\n").length ?? 0), 0);
}

/** The size of each feature the change touched, tests left out, against its size at the base. */
export const featureGrowthCheck: GitCheck = {
  id: "FEA-10",
  roles: ["feature"],
  run(repo, layout) {
    const touched = layout.featureNames(repo.changedFiles.map((file) => file.path));
    return touched
      .map((feature) => ({
        feature,
        before: featureLines(layout, feature, repo.filesAtBase, (path) => repo.readAtBase(path)),
        after: featureLines(layout, feature, repo.files, (path) => repo.read(path)),
      }))
      .filter(({ before, after }) => before > 0 && after > before)
      .map(({ feature, before, after }) => ({
        blocking: false,
        subject: measured(feature, after),
        message: `feature "${feature}" grew from ${String(before)} to ${String(after)} lines (+${String(Math.round(((after - before) / before) * PERCENT))}%)`,
        fix: "feature-slices › One shape for every feature",
      }));
  },
};
