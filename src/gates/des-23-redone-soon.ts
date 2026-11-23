import type { Code } from "../code-scans/code.ts";
import type { Found } from "../turn-end/findings.ts";
import type { Repo } from "../turn-end/repo.ts";
import { daysAgo, type History, type HistoryGate, isSharedProductionCode } from "./history.ts";

/** Code younger than this that is rewritten was not settled when it was written. */
const YOUNG_DAYS = 14;
/** A few lines are a fix. More is a redo. */
const MIN_LINES = 5;

/**
 * DES-23: core and platform code is meant to settle. This reports a change
 * that rewrites lines of it that were written only days ago.
 */
function run(history: History, code: Code, repo: Repo): Found[] {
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
        .filter((age) => age < YOUNG_DAYS);
      return youngAges.length >= MIN_LINES
        ? [
            {
              blocking: false,
              message: `this change rewrites ${String(youngAges.length)} lines written less than ${String(YOUNG_DAYS)} days ago (the newest ${String(Math.min(...youngAges))} days ago). Shared code redone this soon was settled too early: decide what it should hide before changing it again`,
              file: path,
              fix: "design-doctrine › Best design over blast radius",
            },
          ]
        : [];
    });
}

export const redoneSoonGate: HistoryGate = { id: "DES-23", roles: [], run };
