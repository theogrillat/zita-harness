/**
 * The process the run on the base commit runs in, started by `baseRunner`
 * so that pi's main thread stays free. It is asked once (`CopyRequest`),
 * says each event as it comes, then its answers, and ends. It ends too when
 * the process that started it goes: nothing waits for its answers any more.
 * Ended so, it leaves its copy of the base commit for the next run to remove
 * once a day old, and a tool command it was running runs on to its end.
 */
import { runOnCopy, type CopyMessage, type CopyRequest } from "./base-run.ts";

const say = (message: CopyMessage) =>
  new Promise<void>((done) => {
    if (process.send === undefined) return done();
    process.send(message, undefined, {}, () => done());
  });

const orphaned = () => process.exit(1);
process.on("disconnect", orphaned);
process.once("message", (request: CopyRequest) => {
  void (async () => {
    try {
      const answers = await runOnCopy(request.place, request.commit, request.checks, (event) => void say({ kind: "event", event }));
      await say({ kind: "answers", answers });
    } catch (error) {
      await say({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
    // Done: nothing it started is waited for, whatever handle is still open.
    process.off("disconnect", orphaned);
    process.exit(0);
  })();
});
