import type { Code } from "../code-scans/code.ts";
import { named, type Found } from "../turn-end/findings.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Thresholds } from "../thresholds.ts";
import { daysAgo, type History, type HistoryGate, isSharedProductionCode } from "./history.ts";

/**
 * DES-23: core and platform code is meant to settle. This reports a change
 * that rewrites lines of it that were written only days ago. A few lines are
 * a fix; more is a redo.
 */
function run(history: History, code: Code, repo: Repo, limits: Thresholds): Found[] {
  const youngDays = limits["young-code-days"];
  return repo.changedFiles
    .map((file) => file.path)
    .filter((path) => isSharedProductionCode(code.layout, path))
    .flatMap((path): Found[] => {
      const times = history.lineTimes(path);
      const youngAges = repo.removedLines
        .filter((removed) => removed.path === path)
        .map((removed) => times[removed.line - 1])
        .filter((time) => time !== undefined)
        .map((time) => daysAgo(history, time))
        .filter((age) => age < youngDays);
      return youngAges.length >= limits["redone-lines-min"]
        ? [
            {
              blocking: false,
              // The file alone: how many of its lines count as young changes as days pass, on the same code.
              subject: named(path),
              message: `this change rewrites ${String(youngAges.length)} lines written less than ${String(youngDays)} days ago (the newest ${String(Math.min(...youngAges))} days ago). Shared code redone this soon was settled too early: decide what it should hide before changing it again`,
              file: path,
              fix: "design-doctrine › Best design over blast radius",
            },
          ]
        : [];
    });
}

export const redoneSoonGate: HistoryGate = { id: "DES-23", roles: [], run };
