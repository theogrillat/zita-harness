/**
 * The process the push checks run in when zita checks a push in pi before
 * git starts (`push-check.ts`), so pi's main thread stays free. It is asked
 * once, with the folder holding `.zita/`, runs `zita check push` there as
 * the hook does, says each line and each event of the run on the base commit
 * as they come, then its exit code, and ends. It ends too when the process
 * that started it goes: nothing waits for its answer any more.
 */
import { checkStage } from "./gate.ts";
import type { PushCheckMessage, PushCheckRequest } from "./push-check.ts";

const say = (message: PushCheckMessage) =>
  new Promise<void>((done) => {
    if (process.send === undefined) return done();
    process.send(message, undefined, {}, () => done());
  });

const orphaned = () => process.exit(1);
process.on("disconnect", orphaned);
process.once("message", (request: PushCheckRequest) => {
  void (async () => {
    try {
      const code = await checkStage(
        "push",
        request.dir,
        { out: (text) => void say({ kind: "out", text }), err: (text) => void say({ kind: "err", text }) },
        (event) => void say({ kind: "base-run", event }),
      );
      await say({ kind: "exit", code });
    } catch (error) {
      await say({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
    // Done: nothing it started is waited for, whatever handle is still open.
    process.off("disconnect", orphaned);
    process.exit(0);
  })();
});
