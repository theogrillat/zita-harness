import type { TurnEndCheck } from "../findings.ts";
import { featureWallsCheck, layerWallsCheck, platformWallsCheck, sharedTooEarlyCheck } from "./graph.ts";
import { stagedSecretsCheck } from "./prd-13-staged-secrets.ts";
import { securityCheck } from "./prd-17-security.ts";
import { deadCodeCheck } from "./sim-1-dead-code.ts";
import { copyPasteCheck } from "./sim-5-copy-paste.ts";
import { newLinesCoveredCheck, testsPassCheck, testTimingsCheck } from "./tests.ts";

/** The checks that run a tool: the repo's tests, zita's analysers, and the scanners the machine holds. */
export const TOOL_CHECKS: readonly TurnEndCheck[] = [
  testsPassCheck,
  newLinesCoveredCheck,
  testTimingsCheck,
  deadCodeCheck,
  featureWallsCheck,
  platformWallsCheck,
  layerWallsCheck,
  sharedTooEarlyCheck,
  copyPasteCheck,
  stagedSecretsCheck,
  securityCheck,
];
