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
import { checkChange } from "./check-change.ts";
import { keyOf, putToAgent } from "./disputes.ts";
import { describeDispute, formatFinding, showFinding, type CheckFinding } from "./findings.ts";
import { logRun, type RunOutcome } from "./log.ts";
import { isRepeat, type TurnEndRun } from "./repeat.ts";
import { FINDINGS_MESSAGE, type DecisionDesk, type OutsideFinding } from "../reviews/index.ts";
import type { TypeCheck } from "../type-check.ts";
import { describeUnjudged, type Court } from "../judged/judge.ts";
import type { ZoneSession } from "../zones.ts";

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
  /** The sessions whose zone override the turn end follows: none when this session holds no override, else this session alone. */
  zoneSessions(): readonly ZoneSession[];
}

/** One stable ID per finding and change: an edit makes every finding new, to be decided again. */
function idOf(change: string, finding: CheckFinding): string {
  return createHash("sha256").update(JSON.stringify([change, formatFinding(finding)])).digest("hex").slice(0, 16);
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

function show(ctx: ExtensionContext, message: string, level: "info" | "warning"): void {
  if (ctx.hasUI) ctx.ui.notify(message, level);
  else process.stdout.write(`${message}\n`);
}

export default function turnEnd(pi: ExtensionAPI, setup: TurnEndSetup, desk: DecisionDesk): void {
  /** The last run of this session: one send-back per change. */
  let last: TurnEndRun | null = null;

  pi.on("session_start", () => {
    last = null;
  });

  pi.on("agent_before_settle", async (event: AgentBeforeSettleEvent, ctx) => {
    if (event.outcome !== "completed") return undefined;
    const stateDir = setup.stateDir(ctx.cwd);
    const checked = await checkChange(setup.gitRoot(ctx.cwd), setup.zitaDir(ctx.cwd), "turn-end", {
      stateDir,
      types: setup.typeCheck(),
      court: setup.court(ctx),
      zoneSessions: setup.zoneSessions(),
    });
    if (checked === null) return undefined;
    const { run, size, fingerprint } = checked;
    // A judge that cannot answer is reported to the developer, and never blocks.
    if (run.unjudged !== undefined && run.unjudged.length > 0)
      show(ctx, `zita: some judged checks wait for a later run:\n${describeUnjudged(run.unjudged)}`, "warning");

    // A finding with an open or waived dispute is not put to the agent again: it waits for a person, or a person waived it.
    const forAgent = run.findings.filter((finding) => finding.dispute === undefined || putToAgent(finding.dispute.state, "turn-end"));
    const held = run.findings.filter((finding) => !forAgent.includes(finding));
    if (held.length > 0) show(ctx, describeHeld(held), "info");
    const blocking = forAgent.filter((finding) => finding.blocking);
    // A verdict the judge gave in this run is put to the agent once, though it does not block.
    const judged = forAgent.filter((finding) => !finding.blocking && finding.judged === "new");
    // A verdict given before was already put to the agent: its decision stands, so it is not asked again.
    const toDecide = forAgent.filter((finding) => finding.blocking || finding.judged !== "known");
    // What sends the agent back: the blocking findings and the new verdicts. A run that only repeats them changed nothing.
    const sendsBack = [...blocking, ...judged];
    const now: TurnEndRun = { change: fingerprint, sendsBack: sendsBack.map(formatFinding) };
    const repeat = isRepeat(last, now);
    last = now;

    const record = (outcome: RunOutcome) => logRun(stateDir, { stage: "turn-end", size, run, outcome });
    if (sendsBack.length === 0) {
      await record(run.findings.length === 0 ? "clean" : "recorded");
      return undefined;
    }
    const list = sendsBack.map((finding) => `- ${showFinding(finding)}`).join("\n");
    const found = [
      ...(blocking.length > 0 ? [`${String(blocking.length)} blocking problems`] : []),
      ...(judged.length > 0 ? [`${String(judged.length)} judged findings`] : []),
    ].join(" and ");
    if (repeat) {
      await record("left-standing");
      show(ctx, `zita: the turn ended with ${found} left standing. The agent was sent back with them and changed nothing since:\n${list}`, "warning");
      return undefined;
    }
    const message = desk.admitTurnEnd(toDecide.map((finding) => toDecision(fingerprint, finding)));
    if (message === null) {
      await record("recorded");
      show(ctx, `zita: the turn-end checks found ${found}. The reviews are off, so the agent was not sent back:\n${list}`, "warning");
      return undefined;
    }
    await record("sent-back");
    show(ctx, `zita: the turn-end checks found ${found}. The agent is sent back once to decide on each.`, "info");
    return {
      entries: [...event.entries, { type: "custom_message" as const, customType: FINDINGS_MESSAGE, content: message, display: false }],
      continue: true,
    };
  });
}
