/**
 * The push checks, run in pi before the agent's `git push` starts.
 *
 * git opens its connection to the remote before it runs the pre-push hook,
 * and holds it open while the hook runs: a long hook loses the connection,
 * and the agent's command hits its own time limit. So when the agent's bash
 * command runs `git push` in a checkout where zita's pre-push hook is
 * installed, zita runs `zita check push` first, as the hook would, from the
 * same `.zita/` and with the same live sessions' zones. It runs in a process
 * of its own (`child-process.ts`), so pi stays free; the status line says it
 * runs, and for how long, and shows the run on the base commit as the turn
 * end does. The hook stays the gate: it takes over the run just kept
 * (`push-run.ts`) in seconds.
 */
import { dirname } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { askChild } from "./child-process.ts";
import { readHooks } from "./hooks.ts";
import { describeDuration } from "./progress.ts";
import { resolveStatus } from "./status.ts";
import type { BaseRunEvent } from "./turn-end/base-run-progress.ts";

/** What the process that runs the push checks is asked: the folder holding `.zita/`, as the hook names it. */
export interface PushCheckRequest {
  dir: string;
}

/** What it says while it runs: each line the hook would print, and each event of the run on the base commit. Its answer is the exit code. */
export type PushCheckEvent = { kind: "line"; text: string } | { kind: "base-run"; event: BaseRunEvent };

/** How the push checks before git ended. */
export type PushCheckResult =
  /** They did not run: zita is off here, or its pre-push hook is not installed. */
  | { kind: "not-run" }
  /** Nothing blocks: git may push. */
  | { kind: "passed" }
  /** A blocking finding: `message` is what the hook would print. */
  | { kind: "blocked"; message: string }
  /** The checks could not run in pi; the hook runs them. */
  | { kind: "failed"; reason: string }
  /** Stopped with the agent's run, before they ended. */
  | { kind: "stopped" };

/** Where the process's code is: next to this file, as TypeScript under the tests and as JavaScript once built. */
function childUrl(): URL {
  return new URL(import.meta.url.endsWith(".ts") ? "./push-check-child.ts" : "./push-check-child.js", import.meta.url);
}

/** Runs `zita check push` for the `.zita/` in `dir` in a process of its own, telling `tellBaseRun` of the run on the base commit. */
export async function runPushCheck(dir: string, tellBaseRun: (event: BaseRunEvent) => void, signal?: AbortSignal): Promise<PushCheckResult> {
  const printed: string[] = [];
  const tell = (event: PushCheckEvent) => {
    if (event.kind === "line") printed.push(event.text);
    else tellBaseRun(event.event);
  };
  try {
    const result = await askChild<PushCheckRequest, PushCheckEvent, number>(childUrl(), { dir }, tell, signal);
    switch (result.kind) {
      case "answered":
        return result.answer === 0 ? { kind: "passed" } : { kind: "blocked", message: printed.join("\n") };
      case "failed":
        return { kind: "failed", reason: result.reason };
      case "stopped":
        return { kind: "stopped" };
    }
  } finally {
    // The run on the base commit may have been cut short: its status line goes.
    tellBaseRun({ kind: "ended" });
  }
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

/**
 * Runs the push checks for the session's checkout before the agent's
 * `git push`, where zita is active and its pre-push hook is installed: with
 * no zita hook nothing would check the push, and zita adds no check the
 * developer did not install.
 */
export async function checkBeforePush(ctx: ExtensionContext, tellBaseRun: (event: BaseRunEvent) => void): Promise<PushCheckResult> {
  const status = await resolveStatus(ctx.cwd);
  if (status.state !== "active") return { kind: "not-run" };
  const hooks = await readHooks(ctx.cwd);
  if (hooks.state !== "found" || hooks.hooks.find((hook) => hook.name === "pre-push")?.kind !== "zita") return { kind: "not-run" };
  const done = showRunning(ctx);
  try {
    return await runPushCheck(dirname(status.zitaDir), tellBaseRun, ctx.signal);
  } finally {
    done();
  }
}

/** What the agent is told when the push checks were stopped before they ended. */
export const PUSH_CHECK_STOPPED = "zita: the push checks were stopped before they ended, so git push did not run.";

/**
 * What the agent's command becomes after the push checks: refused, with the
 * reason, or run. The hook is the gate, and the checks only run it early: a
 * blocking result refuses a command that runs git alone, and lets one that
 * runs anything else first go on, since that may change the files before the
 * push; the hook then decides. `tell` says to the developer what the agent is
 * not told.
 */
export function commandAfter(result: PushCheckResult, gitOnly: boolean, tell: (message: string, level: "info" | "warning") => void): string | null {
  switch (result.kind) {
    case "not-run":
    case "passed":
      return null;
    case "stopped":
      return PUSH_CHECK_STOPPED;
    case "blocked":
      if (gitOnly) return result.message;
      tell("zita: the push checks found a blocking problem before git started. The command runs other commands before its push, which may change the files, so it runs, and the pre-push hook decides.", "info");
      return null;
    case "failed":
      tell(`zita could not check the push before git started (${result.reason}); the pre-push hook checks it.`, "warning");
      return null;
  }
}
