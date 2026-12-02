import { named, type GitCheck } from "../findings.ts";

/**
 * When a change adds a feature, the files it touched outside that feature and
 * the registries. Each one is a place the feature leaked into.
 */
export const plugInCostCheck: GitCheck = {
  id: "FEA-9",
  roles: ["feature"],
  run(repo, layout) {
    const features = layout.featureNames(repo.files);
    const existing = new Set(layout.featureNames(repo.filesAtBase));
    const newFeatures = features.filter((feature) => !existing.has(feature));
    const outside = repo.changedFiles
      .map((file) => file.path)
      .filter((path) => layout.playsAnyRole(path) && !layout.plays(path, "registry") && layout.featureOf(path, features) === null);
    if (outside.length === 0) return [];
    return newFeatures.map((feature) => ({
      blocking: false,
      subject: named(feature),
      message: `new feature "${feature}" came with ${String(outside.length)} files changed outside its folders and the registries: ${outside.join(", ")}`,
      fix: "feature-slices › Wired in one place",
    }));
  },
};
