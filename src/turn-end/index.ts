/**
 * The checks that run when the agent ends a turn.
 *
 * Before the run settles, zita reads the change (the working tree against
 * where the branch left the repo's default branch), runs every turn-end check
 * whose ID is `applied`, and records the run in the findings log. A blocking
 * finding sends the agent back once, with every finding of the run to decide
 * through the reviewers' decision step. When it stops again having changed
 * nothing, and no blocking finding is new, the turn ends and the findings go
 * to the developer.
 */
import { createHash } from "node:crypto";
import type { AgentBeforeSettleEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { changeSize } from "./checks/ctx-1-change-size.ts";
import { formatFinding, type CheckFinding } from "./findings.ts";
import { gitRepo } from "./git-repo.ts";
import { logRun, type RunOutcome } from "./log.ts";
import { fingerprintOf, isRepeat, type TurnEndRun } from "./repeat.ts";
import type { Repo } from "./repo.ts";
import { CHECK_FAILED, runChecks, TURN_END_CHECKS, type CheckRun } from "./run.ts";
import type { BlockingOverrides } from "../blocking.ts";
import { readManifest } from "../manifest.ts";
import { FINDINGS_MESSAGE, type DecisionDesk, type OutsideFinding } from "../reviews/index.ts";
import { readRoleMap } from "../roles.ts";

/** Where a session's repo and its `.zita/` are, and where zita keeps its files for that checkout. */
export interface TurnEndSetup {
  gitRoot(cwd: string): string;
  zitaDir(cwd: string): string;
  /** zita's folder for this checkout, on the machine. The findings log goes in it. */
  stateDir(cwd: string): string;
}

/** One stable ID per finding and change: an edit makes every finding new, to be decided again. */
function idOf(change: string, finding: CheckFinding): string {
  return createHash("sha256").update(JSON.stringify([change, formatFinding(finding)])).digest("hex").slice(0, 16);
}

function toDecision(change: string, finding: CheckFinding): OutsideFinding {
  const rule = finding.blocking ? "Blocking: fix it, or dispute it with the reason it is wrong." : "Non-blocking: accept or reject it.";
  return {
    blocking: finding.blocking,
    id: idOf(change, finding),
    file: finding.file ?? "",
    line: finding.line ?? 0,
    title: `${finding.check} · ${finding.message}`,
    evidence: finding.fix === undefined ? rule : `${rule} → ${finding.fix}`,
    revision: change,
  };
}

/**
 * The repo's blocking override per check ID, applied to every finding of that
 * ID. A finding that says its check did not run stays blocking: a crash is
 * never waved through.
 */
function withOverrides(run: CheckRun, overrides: BlockingOverrides): CheckRun {
  return {
    ...run,
    findings: run.findings.map((finding) =>
      finding.message.startsWith(CHECK_FAILED) ? finding : { ...finding, blocking: overrides.get(finding.check) ?? finding.blocking },
    ),
  };
}

function show(ctx: ExtensionContext, message: string, level: "info" | "warning"): void {
  if (ctx.hasUI) ctx.ui.notify(message, level);
  else process.stdout.write(`${message}\n`);
}

/** Reads the change. When git cannot, every applied check is a blocking finding that says it did not run. */
function readChange(gitRoot: string, base: string, applied: ReadonlySet<string>): Repo | CheckRun {
  try {
    return gitRepo(gitRoot, base);
  } catch (error) {
    const ids = TURN_END_CHECKS.map((check) => check.id).filter((id) => applied.has(id));
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ran: ids,
      roleNotMapped: [],
      findings: ids.map((check) => ({ check, blocking: true, message: `${CHECK_FAILED}: the change could not be read (${reason})` })),
    };
  }
}

export default function turnEnd(pi: ExtensionAPI, setup: TurnEndSetup, desk: DecisionDesk): void {
  /** The last run of this session: one send-back per change. */
  let last: TurnEndRun | null = null;

  pi.on("session_start", () => {
    last = null;
  });

  pi.on("agent_before_settle", async (event: AgentBeforeSettleEvent, ctx) => {
    if (event.outcome !== "completed") return undefined;
    const zitaDir = setup.zitaDir(ctx.cwd);
    const [manifest, roles] = await Promise.all([readManifest(zitaDir), readRoleMap(zitaDir)]);
    if (!TURN_END_CHECKS.some((check) => manifest.applied.has(check.id))) return undefined;

    const change = readChange(setup.gitRoot(ctx.cwd), roles.base, manifest.applied);
    const repo = "read" in change ? change : null;
    if (repo !== null && repo.changedFiles.length === 0) return undefined;
    const run = withOverrides(repo === null ? (change as CheckRun) : runChecks(repo, roles, manifest.applied), manifest.overrides);
    const size = repo === null ? { files: 0, lines: 0 } : changeSize(repo);
    const fingerprint = repo === null ? "unread" : fingerprintOf(repo);

    const blocking = run.findings.filter((finding) => finding.blocking);
    const now: TurnEndRun = { change: fingerprint, blocking: blocking.map(formatFinding) };
    const repeat = isRepeat(last, now);
    last = now;

    const record = (outcome: RunOutcome) => logRun(setup.stateDir(ctx.cwd), { size, run, outcome });
    if (blocking.length === 0) {
      await record(run.findings.length === 0 ? "clean" : "recorded");
      return undefined;
    }
    const list = blocking.map((finding) => `- ${formatFinding(finding)}`).join("\n");
    if (repeat) {
      await record("left-standing");
      show(
        ctx,
        `zita: the turn ended with ${String(blocking.length)} blocking problems left standing. The agent was sent back with them and changed nothing since:\n${list}`,
        "warning",
      );
      return undefined;
    }
    const message = desk.admitTurnEnd(run.findings.map((finding) => toDecision(fingerprint, finding)));
    if (message === null) {
      await record("recorded");
      show(ctx, `zita: the turn-end checks found ${String(blocking.length)} blocking problems. The reviews are off, so the agent was not sent back:\n${list}`, "warning");
      return undefined;
    }
    await record("sent-back");
    show(ctx, `zita: the turn-end checks found ${String(blocking.length)} blocking problems. The agent is sent back once to decide on each.`, "info");
    return {
      entries: [...event.entries, { type: "custom_message" as const, customType: FINDINGS_MESSAGE, content: message, display: false }],
      continue: true,
    };
  });
}
