/**
 * The checks that run when the agent ends a turn.
 *
 * Before the run settles, zita reads the change (the working tree against
 * where the branch left the repo's default branch), runs every turn-end check
 * whose ID is `applied`, and records the run in the findings log. A blocking
 * finding, or a non-blocking one the agent has not decided in this session,
 * sends the agent back once, with every finding of the run it has not decided
 * yet, through the reviewers' decision step: a blocking one is fixed or
 * disputed, a non-blocking one accepted or rejected. The change's size and
 * the history checks ride along: on their own they never send the agent back,
 * they are only put to it beside a finding that does. When it stops again
 * having changed nothing, and nothing that sends it back is new, the turn ends
 * and the findings go to the developer.
 *
 * Only what the change made is put to the agent: the baseline takes the old
 * findings out of the run, and the developer is shown, never the agent, the
 * drift and the findings of a stale or unrecorded check.
 *
 * Before that, the judge settles each open dispute it may: a waived one blocks
 * nowhere, an upheld one sends the agent back with the judge's reason. Each
 * verdict shows as a card.
 */
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type { AgentBeforeSettleEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { showBaseRun, type BaseRunEvent } from "./base-run-progress.ts";
import { checkChange, reusable, type FoundBefore } from "./check-change.ts";
import { sharedBaseRuns } from "./base-run.ts";
import { keyOf, putToAgent } from "./disputes.ts";
import { describeDispute, formatFinding, showFinding, type CheckFinding } from "./findings.ts";
import { logRun, type RunOutcome } from "./log.ts";
import { logProvenance } from "./provenance.ts";
import { describeNoBaseline, describeSorted } from "./ratchet.ts";
import { isRepeat, type TurnEndRun } from "./repeat.ts";
import { FINDINGS_MESSAGE, type DecisionDesk, type OutsideFinding } from "../reviews/index.ts";
import { DECISION_MESSAGE, type CardDetails } from "../reviews/finding-card.ts";
import { judgeDisputes, type DisputeCourt, type DisputeJudgement, type SettledDispute } from "../judged/dispute-judge.ts";
import type { TypeCheck } from "../type-check.ts";
import { HISTORY_GATES } from "../gates/index.ts";
import { describeUnjudged, type Court } from "../judged/judge.ts";
import type { ZoneSession } from "../zones.ts";
import { describeQueued, slotWhenNeeded, takeRunSlot, type RunSlot } from "../run-slots.ts";

/** Where a session's repo and its `.zita/` are, and where zita keeps its files for that checkout. */
export interface TurnEndSetup {
  gitRoot(cwd: string): string;
  zitaDir(cwd: string): string;
  /** zita's folder for this checkout, on the machine. The findings log goes in it. */
  stateDir(cwd: string): string;
  /** The session's loaded type check, reused by the gate so projects are not loaded twice. */
  typeCheck(): TypeCheck | undefined;
  /** The judge the judged checks ask, with the verdicts it gave before. */
  court(ctx: ExtensionContext): Court;
  /** The judge that settles open disputes, on the repo's judge model, with the verdicts it gave before. */
  disputeCourt(ctx: ExtensionContext): Promise<DisputeCourt>;
  /** The sessions whose zone override the turn end follows: none when this session holds no override, else this session alone. */
  zoneSessions(): readonly ZoneSession[];
}

/**
 * A finding as the agent is asked about it. An upheld dispute counts with its
 * settlement: a verdict given since the agent disputed it is news, so the
 * finding is a new question, sent back once more.
 */
function askedAs(finding: CheckFinding): string {
  return finding.dispute?.state === "upheld" ? `${formatFinding(finding)} · upheld ${finding.dispute.settledAt}` : formatFinding(finding);
}

/** One stable ID per finding and change: an edit, or an upheld verdict, makes a finding new, to be decided again. */
function idOf(change: string, finding: CheckFinding): string {
  return createHash("sha256").update(JSON.stringify([change, askedAs(finding)])).digest("hex").slice(0, 16);
}

function toDecision(change: string, finding: CheckFinding): OutsideFinding {
  const rule = finding.blocking
    ? "Blocking: fix it, or dispute it with the reason it is wrong."
    : finding.judged === undefined
      ? "Non-blocking: accept or reject it."
      : "Non-blocking, judged by a model, which can be wrong: accept it and fix it, or reject it with your reason. A rejection stands.";
  const evidence = finding.fix === undefined ? rule : `${rule} → ${finding.fix}`;
  return {
    blocking: finding.blocking,
    id: idOf(change, finding),
    file: finding.file ?? "",
    line: finding.line ?? 0,
    title: `${finding.check} · ${finding.message}`,
    evidence: finding.dispute === undefined ? evidence : `${evidence} Already ${describeDispute(finding.dispute)}`,
    revision: change,
    origin: keyOf(finding),
    by: finding.by,
  };
}

/**
 * The checks whose non-blocking findings never send the agent back on their
 * own. They are put to it only beside a finding that does. The change's size
 * is found on every change. The history gates are design hints, not worth a
 * round with the agent each. A repo that marks one blocking still blocks on it.
 */
const RIDES_ALONG: ReadonlySet<string> = new Set(["CTX-1", ...HISTORY_GATES.map((gate) => gate.id)]);

/** The findings held from the agent by their dispute, as the developer is shown them: the open ones wait for a person, the waived ones are notes. */
function describeHeld(held: readonly CheckFinding[]): string {
  const list = (findings: readonly CheckFinding[]) => findings.map((finding) => `- ${showFinding(finding)}`);
  const open = held.filter((finding) => finding.dispute?.state === "open");
  const waived = held.filter((finding) => finding.dispute?.state === "waived");
  return [
    ...(open.length > 0
      ? [`zita: open disputes wait for a person (${String(open.length)}). The agent is not sent back with them; each stops the push until it is settled with \`zita disputes\`:`, ...list(open)]
      : []),
    ...(waived.length > 0 ? [`zita: waived disputes, notes only (${String(waived.length)}):`, ...list(waived)] : []),
  ].join("\n");
}

/** How each verdict of the judge reads on its card. */
const VERDICT_CARD: Record<SettledDispute["state"], { decision: string; heading: string }> = {
  waived: { decision: "judge-waived", heading: "Waived by the judge: a note, it blocks nowhere." },
  upheld: { decision: "judge-upheld", heading: "Upheld by the judge: it blocks until it is fixed." },
};

/** The card of a judge's verdict on a dispute: the finding as it now stands, the agent's reason and the judge's. */
function verdictCard({ finding, dispute }: { finding: CheckFinding; dispute: SettledDispute }): { content: string; details: CardDetails } {
  const look = VERDICT_CARD[dispute.state];
  const details = {
    title: `${finding.check} · ${finding.message}`,
    file: finding.file ?? "",
    line: finding.line ?? 0,
    evidence: `Disputed by the agent: “${dispute.reason}”`,
    decision: look.decision,
    reason: dispute.settledReason,
    reviewer: "turn-end judge",
  } satisfies CardDetails;
  return { content: `**${look.heading}**\n\n${showFinding(finding)}`, details };
}

/** The disputes the judge could not settle, as the developer is told: each stays open. */
function describeUnsettled(failed: readonly Extract<DisputeJudgement, { failed: string }>[]): string {
  return [
    `zita: the judge could not settle ${String(failed.length)} dispute${failed.length === 1 ? "" : "s"}; each stays open and waits for a person:`,
    ...failed.map(({ finding, failed: why }) => `- ${formatFinding(finding)}: ${why}`),
  ].join("\n");
}

function show(ctx: ExtensionContext, message: string, level: "info" | "warning"): void {
  if (ctx.hasUI) ctx.ui.notify(message, level);
  else process.stdout.write(`${message}\n`);
}

/** The status line a run on the base commit keeps while it runs. */
const BASE_RUN_STATUS = "zita-base-run";

/** Shows a run on the base commit on pi's status line, step by step with the time it has run, and clears it when the run is over. */
export function baseRunShown(ctx: ExtensionContext): (event: BaseRunEvent) => void {
  return showBaseRun((line) => {
    if (!ctx.hasUI) return;
    try {
      ctx.ui.setStatus(BASE_RUN_STATUS, line);
    } catch {
      // pi now takes input during the run: a session replaced or reloaded meanwhile has no status line left to show it on.
    }
  });
}

/** The status line a turn end keeps while it waits for a run slot. */
const QUEUE_STATUS = "zita-run-queue";

/** Takes a run slot for the turn end, showing its place in the queue on pi's status line while it waits. `signal` ends the wait. */
async function queueShown(ctx: ExtensionContext, signal: AbortSignal): Promise<RunSlot> {
  const set = (line: string | undefined) => {
    if (!ctx.hasUI) return;
    try {
      ctx.ui.setStatus(QUEUE_STATUS, line);
    } catch {
      // A session replaced or reloaded meanwhile has no status line left to show it on.
    }
  };
  let waited = false;
  try {
    return await takeRunSlot(
      (position) => {
        waited = true;
        set(`zita: turn-end checks ${describeQueued(position)}`);
      },
      { signal },
    );
  } finally {
    if (waited) set(undefined);
  }
}

export default function turnEnd(pi: ExtensionAPI, setup: TurnEndSetup, desk: DecisionDesk): void {
  /** The last run of this session: one send-back per change. */
  let last: TurnEndRun | null = null;
  /** What the last run found, taken over by a run on the same change: a turn that changed no file runs no check again. */
  let lastFound: FoundBefore | undefined;

  /** Ends a turn end's wait for a run slot when the session ends: a run for a session that is gone would only take a slot from another. */
  let session = new AbortController();

  pi.on("session_start", () => {
    last = null;
    lastFound = undefined;
  });
  pi.on("session_shutdown", () => {
    session.abort(new Error("the session ended while its turn end waited for a run slot"));
    session = new AbortController();
  });

  pi.on("agent_before_settle", async (event: AgentBeforeSettleEvent, ctx) => {
    if (event.outcome !== "completed") return undefined;
    const stateDir = setup.stateDir(ctx.cwd);
    const gitRoot = setup.gitRoot(ctx.cwd);
    const zitaDir = setup.zitaDir(ctx.cwd);
    const { signal } = session;
    const slot = slotWhenNeeded(() => queueShown(ctx, signal));
    let checked: Awaited<ReturnType<typeof checkChange>>;
    try {
      checked = await checkChange(gitRoot, zitaDir, "turn-end", {
        stateDir,
        baseRunsDir: () => sharedBaseRuns(gitRoot, zitaDir),
        types: setup.typeCheck(),
        court: setup.court(ctx),
        zoneSessions: setup.zoneSessions(),
        tellBaseRun: baseRunShown(ctx),
        earlier: lastFound,
        slot,
      });
    } catch (error) {
      // The session ended while the turn end waited its turn: nothing ran, and nobody is left to tell.
      if (signal.aborted) return undefined;
      throw error;
    } finally {
      await slot.release();
    }
    // A run with a check that failed, or a question the judge has yet to be asked, is run again whole.
    lastFound = checked !== null && reusable(checked.run) ? checked.found : undefined;
    if (checked === null) return undefined;
    const { size, fingerprint } = checked;
    // Every line this run logs, its settlements included, comes from the same place.
    const provenance = await logProvenance(gitRoot, stateDir);
    // The judge settles the open disputes it may before anything is put to the agent.
    const settled = await judgeDisputes(checked.run, await setup.disputeCourt(ctx), stateDir, dirname(setup.zitaDir(ctx.cwd)), provenance);
    const run = settled.run;
    for (const judgement of settled.judgements) {
      if ("failed" in judgement) continue;
      pi.sendMessage({ customType: DECISION_MESSAGE, display: true, ...verdictCard(judgement) }, { triggerTurn: false });
    }
    const unsettled = settled.judgements.filter((judgement) => "failed" in judgement);
    if (unsettled.length > 0) show(ctx, describeUnsettled(unsettled), "warning");
    // A judge that cannot answer is reported to the developer, and never blocks.
    if (run.unjudged !== undefined && run.unjudged.length > 0)
      show(ctx, `zita: some judged checks wait for a later run:\n${describeUnjudged(run.unjudged)}`, "warning");

    // A finding with an open or waived dispute is not put to the agent again: it waits for a person, or a person waived it.
    const forAgent = run.findings.filter((finding) => finding.dispute === undefined || putToAgent(finding.dispute.state, "turn-end"));
    const held = run.findings.filter((finding) => !forAgent.includes(finding));
    if (held.length > 0) show(ctx, describeHeld(held), "info");
    // What the baseline kept out of the run is for a person: drift, a stale or unrecorded check, a check that could not run on the base commit.
    const kept = describeSorted(run.baseline);
    if (kept.length > 0) show(ctx, kept.join("\n"), "info");
    // Said beside what blocks: with no baseline, every finding counts as new.
    const noBaseline = describeNoBaseline(run.baseline);
    const why = noBaseline === null ? "" : `\n${noBaseline}`;
    const blocking = forAgent.filter((finding) => finding.blocking);
    // A verdict the judge gave in this run is put to the agent once, though it does not block.
    const judged = forAgent.filter((finding) => !finding.blocking && finding.judged === "new");
    // A non-blocking finding is put to the agent until it decides it, per edit or at an earlier turn end: its decision stands.
    const undecided = forAgent.filter((finding) => !finding.blocking && finding.judged === undefined && !desk.decided(keyOf(finding)));
    // A verdict given before was already put to the agent: its decision stands, so it is not asked again.
    const putToAgentNow = new Set([...blocking, ...judged, ...undecided]);
    const toDecide = forAgent.filter((finding) => putToAgentNow.has(finding));
    const undecidedSending = undecided.filter((finding) => !RIDES_ALONG.has(finding.check));
    // What sends the agent back: the blocking findings, the new verdicts and the undecided findings. A run that only repeats them changed nothing.
    const sendsBack = [...blocking, ...judged, ...undecidedSending];
    const now: TurnEndRun = { change: fingerprint, sendsBack: sendsBack.map(askedAs) };
    const repeat = isRepeat(last, now);
    // Only a run that sent the agent back can be repeated: one that did not leaves nothing the agent was told.
    last = repeat ? last : null;

    const record = (outcome: RunOutcome) => logRun(stateDir, provenance, { stage: "turn-end", size, run, outcome });
    if (sendsBack.length === 0) {
      await record(run.findings.length === 0 ? "clean" : "recorded");
      return undefined;
    }
    const list = sendsBack.map((finding) => `- ${showFinding(finding)}`).join("\n");
    const found = [
      ...(blocking.length > 0 ? [`${String(blocking.length)} blocking problems`] : []),
      ...(judged.length > 0 ? [`${String(judged.length)} judged findings`] : []),
      ...(undecidedSending.length > 0 ? [`${String(undecidedSending.length)} non-blocking findings`] : []),
    ].join(" and ");
    if (repeat) {
      await record("left-standing");
      show(ctx, `zita: the turn ended with ${found} left standing. The agent was sent back with them and changed nothing since:\n${list}${why}`, "warning");
      return undefined;
    }
    const admitted = desk.admitTurnEnd(toDecide.map((finding) => toDecision(fingerprint, finding)));
    if (admitted.kind === "off") {
      await record("recorded");
      show(ctx, `zita: the turn-end checks found ${found}. The reviews are off, so the agent was not sent back:\n${list}${why}`, "warning");
      return undefined;
    }
    // Each one was already decided under this change, such as before a reload: nothing is asked again.
    if (admitted.kind === "decided") {
      await record("recorded");
      return undefined;
    }
    last = now;
    await record("sent-back");
    show(ctx, `zita: the turn-end checks found ${found}. The agent is sent back once to decide on each.${why}`, "info");
    return {
      entries: [...event.entries, { type: "custom_message" as const, customType: FINDINGS_MESSAGE, content: admitted.message, display: false }],
      continue: true,
    };
  });
}
