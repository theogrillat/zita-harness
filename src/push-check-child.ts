/**
 * The process the push checks run in when zita checks a push in pi before
 * git starts (`push-check.ts`), so pi's main thread stays free. It runs
 * `zita check push` from the folder it is asked, as the hook does, says each
 * line it prints and each event of the run on the base commit as they come,
 * and answers with its exit code.
 */
import { answerParent } from "./child-process.ts";
import { checkStage } from "./gate.ts";
import type { PushCheckEvent, PushCheckRequest } from "./push-check.ts";

answerParent<PushCheckRequest, PushCheckEvent, number>((request, tell) =>
  checkStage(
    "push",
    request.dir,
    { out: (text) => tell({ kind: "line", text }), err: (text) => tell({ kind: "line", text }) },
    (event) => tell({ kind: "base-run", event }),
  ),
);
