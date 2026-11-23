import { type Code, productionFiles } from "../code-scans/code.ts";
import { complexity } from "../code-scans/functions.ts";
import type { Found } from "../turn-end/findings.ts";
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
  const matchCalls = new Set(code.settings.matchCalls);
  return productionFiles(code)
    .map((file) => ({ path: code.pathOf(file), changes: commitsTouching(history, code.pathOf(file)).length, complexity: complexity(file, matchCalls) }))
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
            message: `hotspot #${String(index + 1)}: changed ${String(hotspot.changes)} times, complexity ${String(hotspot.complexity)}, and this change makes it ${String(growth)} lines longer. Split it by job before adding to it`,
            file: hotspot.path,
            fix: "deep-modules › One job",
          },
        ]
      : [];
  });
}

export const hotspotsGate: HistoryGate = { id: "DES-22", roles: [], run };
