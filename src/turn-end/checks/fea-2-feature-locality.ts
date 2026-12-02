import { measured, type GitCheck } from "../findings.ts";
import type { ChangedFile } from "../repo.ts";

const PERCENT = 100;

function changedLines(files: readonly ChangedFile[]): number {
  return files.reduce((sum, file) => sum + file.added + file.deleted, 0);
}

/**
 * For each feature the change touches: the share of changed lines, in files
 * that play a role, that belong to that feature. Registry lines are left out,
 * because wiring a feature in is the one edit it must make outside.
 */
export const featureLocalityCheck: GitCheck = {
  id: "FEA-2",
  roles: ["feature"],
  run(repo, layout) {
    const features = layout.featureNames(repo.files);
    const code = repo.changedFiles.filter((file) => layout.playsAnyRole(file.path) && !layout.plays(file.path, "registry"));
    const total = changedLines(code);
    return features
      .map((feature) => ({
        feature,
        inside: changedLines(code.filter((file) => layout.featureOf(file.path, features) === feature)),
      }))
      .filter(({ inside }) => inside > 0)
      .map(({ feature, inside }) => ({
        blocking: false,
        subject: measured(feature, inside),
        message: `${String(Math.round((inside / total) * PERCENT))}% of the changed code lines are inside feature "${feature}" (${String(inside)} of ${String(total)})`,
        fix: "feature-slices › Nothing reaches in",
      }));
  },
};
