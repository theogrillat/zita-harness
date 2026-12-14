/**
 * The gates: TST-1, which rewrites a copy of the tree and reruns the tests,
 * and the history gates, which read the past and only report. They run at
 * turn end.
 */
import type { TurnEndCheck } from "../turn-end/findings.ts";
import type { HistoryGate } from "./history.ts";
import { reasonsToChangeGate } from "./des-15-reasons-to-change.ts";
import { hotspotsGate } from "./des-22-hotspots.ts";
import { redoneSoonGate } from "./des-23-redone-soon.ts";
import { hiddenCouplingGate } from "./fea-5-hidden-coupling.ts";
import { historyCheck } from "./history.ts";
import { refactorSurvivalCheck } from "./tst-1-refactor-survival.ts";

/** The gates that read the past: design hints, not bugs. */
export const HISTORY_GATES: readonly HistoryGate[] = [hiddenCouplingGate, reasonsToChangeGate, hotspotsGate, redoneSoonGate];

export const GATES: readonly TurnEndCheck[] = [
  refactorSurvivalCheck,
  ...HISTORY_GATES.map(historyCheck),
];
