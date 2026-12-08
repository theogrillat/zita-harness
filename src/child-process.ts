/**
 * Work that takes long runs in a process of its own, so pi's main thread
 * stays free: pi redraws, takes input, and shows each event as it comes. The
 * process is asked once, says each event as it comes, then its answer, and
 * ends. Both sides speak `ChildMessage`.
 */
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

/** What the process says back: each event as it comes, then its answer, or why it could not give one. */
export type ChildMessage<Event, Answer> = { kind: "event"; event: Event } | { kind: "answer"; answer: Answer } | { kind: "error"; message: string };

/** How asking the process ended. */
export type ChildResult<Answer> =
  | { kind: "answered"; answer: Answer }
  /** It stopped before it answered, or crashed: why, with the end of what it wrote on stderr. */
  | { kind: "failed"; reason: string }
  /** `signal` stopped it. */
  | { kind: "stopped" };

/** How much of what the process wrote on stderr is kept, to say why it stopped. */
const STDERR_KEPT = 2000;

/**
 * Starts the process whose code is at `url`, asks it `request`, tells `tell`
 * each event it says, and gives its answer. `signal` stops it; the tool
 * commands it started run on to their end.
 */
export function askChild<Request extends object, Event, Answer>(url: URL, request: Request, tell: (event: Event) => void, signal?: AbortSignal): Promise<ChildResult<Answer>> {
  if (signal?.aborted === true) return Promise.resolve({ kind: "stopped" });
  return new Promise((resolve) => {
    // No flags of the parent: pi's, or a test runner's, are not the child's.
    const child = fork(fileURLToPath(url), [], { execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced" });
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEPT);
    });
    let result: ChildResult<Answer> | null = null;
    child.on("message", (message: ChildMessage<Event, Answer>) => {
      if (message.kind === "event") tell(message.event);
      else if (message.kind === "answer") result = { kind: "answered", answer: message.answer };
      else result = { kind: "failed", reason: message.message };
    });
    child.on("error", (error) => {
      result ??= { kind: "failed", reason: error.message };
    });
    child.on("close", (code, killed) => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted === true) return resolve({ kind: "stopped" });
      if (result !== null) return resolve(result);
      const said = stderr.trim();
      resolve({ kind: "failed", reason: `the process stopped before it answered (${killed === null ? `exit code ${String(code)}` : `signal ${killed}`})${said === "" ? "" : `: ${said}`}` });
    });
    child.send(request);
  });
}

/**
 * The process's side: answers the one request it is asked with `run`, says
 * each event as it comes, and ends. It ends too when the process that started
 * it goes: nothing waits for its answer any more. Ended so, a tool command it
 * was running runs on to its end.
 */
export function answerParent<Request, Event, Answer>(run: (request: Request, tell: (event: Event) => void) => Promise<Answer>): void {
  const say = (message: ChildMessage<Event, Answer>) =>
    new Promise<void>((done) => {
      if (process.send === undefined) return done();
      process.send(message, undefined, {}, () => done());
    });
  const orphaned = () => process.exit(1);
  process.on("disconnect", orphaned);
  process.once("message", (request: Request) => {
    void (async () => {
      try {
        await say({ kind: "answer", answer: await run(request, (event) => void say({ kind: "event", event })) });
      } catch (error) {
        await say({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      }
      // Done: nothing it started is waited for, whatever handle is still open.
      process.off("disconnect", orphaned);
      process.exit(0);
    })();
  });
}
