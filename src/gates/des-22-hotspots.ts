import type { Code } from "../code-scans/code.ts";
import { productionModel } from "../code-scans/model.ts";
import { measured, type Found } from "../turn-end/findings.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Thresholds } from "../thresholds.ts";
import { commitsTouching, type History, type HistoryGate } from "./history.ts";

interface Hotspot {
  path: string;
  changes: number;
  complexity: number;
}

/** The files that are both complex and often changed, worst first. */
function hotspots(history: History, code: Code, limits: Thresholds): Hotspot[] {
  return productionModel(code)
    .map((file) => ({ path: file.path, changes: commitsTouching(history, file.path).length, complexity: file.complexity }))
    .filter((file) => file.changes >= limits["hotspot-changes-min"])
    .toSorted((first, second) => second.changes * second.complexity - first.changes * first.complexity)
    .slice(0, limits["hotspots-ranked"]);
}

/**
 * DES-22: code that is complex and changes often is where the bugs come from.
 * This reports a change that makes one of the worst such files longer.
 */
function run(history: History, code: Code, repo: Repo, limits: Thresholds): Found[] {
  return hotspots(history, code, limits).flatMap((hotspot, index): Found[] => {
    const change = repo.changedFiles.find((file) => file.path === hotspot.path);
    const growth = change === undefined ? 0 : change.added - change.deleted;
    return growth > 0
      ? [
          {
            blocking: false,
            subject: measured(hotspot.path, hotspot.complexity),
            message: `hotspot #${String(index + 1)}: changed ${String(hotspot.changes)} times, complexity ${String(hotspot.complexity)}, and this change makes it ${String(growth)} lines longer. Split it by job before adding to it`,
            file: hotspot.path,
            fix: "deep-modules › One job",
          },
        ]
      : [];
  });
}

export const hotspotsGate: HistoryGate = { id: "DES-22", roles: [], run };
