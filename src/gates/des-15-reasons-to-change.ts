import type { Code } from "../code-scans/code.ts";
import type { Found } from "../turn-end/findings.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Thresholds } from "../thresholds.ts";
import { commitsTouching, type History, type HistoryGate, isSharedProductionCode } from "./history.ts";

/**
 * DES-15: shared code should change for one reason. Here a reason is a
 * feature: this reports a changed core or platform file that past commits
 * changed alongside several different features. Two features can share a
 * need; by default a third one changing the same file is a pattern.
 */
function run(history: History, code: Code, repo: Repo, limits: Thresholds): Found[] {
  const { layout } = code;
  const featureOf = (path: string): string | null => (layout.plays(path, "feature") ? layout.placeOf(path).feature : null);
  return repo.changedFiles
    .map((file) => file.path)
    .filter((path) => isSharedProductionCode(layout, path))
    .flatMap((path): Found[] => {
      const commits = commitsTouching(history, path);
      const features = [...new Set(commits.flatMap((commit) => commit.files).map(featureOf).filter((feature) => feature !== null))].sort();
      return features.length >= limits["shared-file-features-min"]
        ? [
            {
              blocking: false,
              message: `${String(commits.length)} commits changed this file, alongside ${String(features.length)} different features (${features.join(", ")}). Shared code that changes for each feature has more than one job: split it by reason to change, or move each feature's part into the feature`,
              file: path,
              fix: "deep-modules › One job",
            },
          ]
        : [];
    });
}

export const reasonsToChangeGate: HistoryGate = { id: "DES-15", roles: ["feature"], run };
