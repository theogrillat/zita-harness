/**
 * The process the run on the base commit runs in, started by `baseRunner`
 * so that pi's main thread stays free (`child-process.ts`). Ended because
 * pi went, it leaves its copy of the base commit for the next run to remove
 * once a day old.
 */
import { answerParent } from "../child-process.ts";
import { runOnCopy, type CopyAnswer, type CopyRequest } from "./base-run.ts";
import type { BaseRunEvent } from "./base-run-progress.ts";

answerParent<CopyRequest, BaseRunEvent, CopyAnswer[]>((request, tell) => runOnCopy(request.place, request.commit, request.checks, tell, request.testFiles));
