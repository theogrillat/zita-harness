/**
 * The gates: the slow checks, which rewrite a copy of the tree or rerun the
 * tests, and the history gates, which read the past and only report. The
 * history gates and TST-1 run at turn end and push; the others at push and
 * nowhere else.
 */
import type { TurnEndCheck } from "../turn-end/findings.ts";
import type { HistoryGate } from "./history.ts";
import { reasonsToChangeGate } from "./des-15-reasons-to-change.ts";
import { hotspotsGate } from "./des-22-hotspots.ts";
import { redoneSoonGate } from "./des-23-redone-soon.ts";
import { deleteTheFeatureCheck } from "./fea-4-delete-the-feature.ts";
import { hiddenCouplingGate } from "./fea-5-hidden-coupling.ts";
import { historyCheck } from "./history.ts";
import { depthCheck, plantedBugsCheck } from "./mutation.ts";
import { refactorSurvivalCheck } from "./tst-1-refactor-survival.ts";
import { flakyTestsCheck } from "./tst-21-flaky-tests.ts";

/** The gates that read the past: design hints, not bugs. */
export const HISTORY_GATES: readonly HistoryGate[] = [hiddenCouplingGate, reasonsToChangeGate, hotspotsGate, redoneSoonGate];

export const GATES: readonly TurnEndCheck[] = [
  deleteTheFeatureCheck,
  refactorSurvivalCheck,
  flakyTestsCheck,
  plantedBugsCheck,
  depthCheck,
  ...HISTORY_GATES.map(historyCheck),
];
