/**
 * The push checks, run in pi before the agent's `git push` starts.
 *
 * git opens its connection to the remote before it runs the pre-push hook,
 * and holds it open while the hook runs: a long hook loses the connection,
 * and the agent's command hits its own time limit. So when the agent's bash
 * command runs `git push` in a checkout where zita's pre-push hook is
 * installed, zita runs `zita check push` first, as the hook would, from the
 * same `.zita/` and with the same live sessions' zones. It runs in a process
 * of its own, so pi stays free; the status line says it runs, and for how
 * long, and shows the run on the base commit as the turn end does. A
 * blocking result refuses the command with what the hook would print.
 * Otherwise the command runs, and the hook takes over the run just kept
 * (`push-run.ts`) in seconds.
 */
import { fork } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readHooks } from "./hooks.ts";
import { describeDuration } from "./progress.ts";
import { resolveStatus } from "./status.ts";
import type { BaseRunEvent } from "./turn-end/base-run-progress.ts";

/** What the process that runs the push checks is asked: the folder holding `.zita/`, as the hook names it. */
export interface PushCheckRequest {
  dir: string;
}

/** What it says back: each line the hook would print, each event of the run on the base commit, then the exit code, or why it could not run. */
export type PushCheckMessage =
  | { kind: "out" | "err"; text: string }
  | { kind: "base-run"; event: BaseRunEvent }
  | { kind: "exit"; code: number }
  | { kind: "error"; message: string };

/** How the push checks ended. */
export type PushCheckResult =
  /** Nothing blocks: git may push. */
  | { kind: "passed" }
  /** A blocking finding: `message` is what the hook would print. */
  | { kind: "blocked"; message: string }
  /** The checks could not run here; the hook runs them. */
  | { kind: "failed"; reason: string }
  /** Stopped before they ended, with the agent's run. */
  | { kind: "stopped" };

/** Where the process's code is: next to this file, as TypeScript under the tests and as JavaScript once built. */
function childUrl(): URL {
  return new URL(import.meta.url.endsWith(".ts") ? "./push-check-child.ts" : "./push-check-child.js", import.meta.url);
}

/** How much of what the process wrote on stderr is kept, to say why it stopped. */
const STDERR_KEPT = 2000;

/** Runs `zita check push` for the `.zita/` in `dir` in a process of its own, telling `tellBaseRun` of the run on the base commit. */
export function runPushCheck(dir: string, { signal, tellBaseRun }: { signal?: AbortSignal | undefined; tellBaseRun: (event: BaseRunEvent) => void }): Promise<PushCheckResult> {
  if (signal?.aborted === true) return Promise.resolve({ kind: "stopped" });
  return new Promise((resolve) => {
    // No flags of the parent: pi's, or a test runner's, are not the child's.
    const child = fork(fileURLToPath(childUrl()), [], { execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced" });
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEPT);
    });
    const printed: string[] = [];
    let code: number | null = null;
    let failure: string | null = null;
    child.on("message", (message: PushCheckMessage) => {
      switch (message.kind) {
        case "out":
        case "err":
          printed.push(message.text);
          return;
        case "base-run":
          tellBaseRun(message.event);
          return;
        case "exit":
          code = message.code;
          return;
        case "error":
          failure = message.message;
          return;
      }
    });
    child.on("error", (error) => {
      failure ??= error.message;
    });
    child.on("close", (exit, killed) => {
      signal?.removeEventListener("abort", stop);
      // The run on the base commit may have been cut short: its status line goes.
      tellBaseRun({ kind: "ended" });
      if (signal?.aborted === true) return resolve({ kind: "stopped" });
      if (code === 0) return resolve({ kind: "passed" });
      if (code !== null) return resolve({ kind: "blocked", message: printed.join("\n") });
      const said = stderr.trim();
      resolve({ kind: "failed", reason: failure ?? `the check stopped before it answered (${killed === null ? `exit code ${String(exit)}` : `signal ${killed}`})${said === "" ? "" : `: ${said}`}` });
    });
    child.send({ dir } satisfies PushCheckRequest);
  });
}

/** The status line the push checks keep while they run. */
const PUSH_CHECK_STATUS = "zita-push-check";
/** How often the time on the status line moves on. */
const TICK_MS = 1000;

/** Shows that the push checks run, and for how long, on pi's status line, until the returned function clears it. */
function showRunning(ctx: ExtensionContext): () => void {
  const set = (line: string | undefined) => {
    if (!ctx.hasUI) return;
    try {
      ctx.ui.setStatus(PUSH_CHECK_STATUS, line);
    } catch {
      // A session replaced or reloaded meanwhile has no status line left to show it on.
    }
  };
  const since = Date.now();
  const show = () => set(`zita: push checks before git push · ${describeDuration(Math.floor((Date.now() - since) / 1000) * 1000)}`);
  show();
  const clock = setInterval(show, TICK_MS);
  // The clock alone never keeps the process alive.
  clock.unref();
  return () => {
    clearInterval(clock);
    set(undefined);
  };
}

/** What the agent is told when the push checks were stopped before they ended. */
export const PUSH_CHECK_STOPPED = "zita: the push checks were stopped before they ended, so git push did not run.";

/**
 * Runs the push checks before the agent's `git push`, where zita is active
 * and its pre-push hook is installed. Returns the reason to refuse the
 * command, or null to let it run. Checks that cannot run here let it run:
 * the hook runs them, and the developer is told why.
 */
export async function checkBeforePush(ctx: ExtensionContext, tellBaseRun: (event: BaseRunEvent) => void): Promise<string | null> {
  const status = await resolveStatus(ctx.cwd);
  if (status.state !== "active") return null;
  // No zita hook, nothing would check this push: zita adds no check the developer did not install.
  const hooks = await readHooks(ctx.cwd);
  if (hooks.state !== "found" || hooks.hooks.find((hook) => hook.name === "pre-push")?.kind !== "zita") return null;
  const done = showRunning(ctx);
  let result: PushCheckResult;
  try {
    result = await runPushCheck(dirname(status.zitaDir), { signal: ctx.signal, tellBaseRun });
  } finally {
    done();
  }
  switch (result.kind) {
    case "passed":
      return null;
    case "blocked":
      return result.message;
    case "stopped":
      return PUSH_CHECK_STOPPED;
    case "failed":
      if (ctx.hasUI) ctx.ui.notify(`zita could not check the push before git started (${result.reason}); the pre-push hook checks it.`, "warning");
      return null;
  }
}
