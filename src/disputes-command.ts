/**
 * `zita disputes`: the disputes standing in this checkout, and how a person
 * settles one.
 *
 *   zita disputes [--json]                 lists them, with their state, finding and reason
 *   zita disputes waive <id> <reason>      the finding is wrong here: a note everywhere
 *   zita disputes uphold <id> <reason>     the finding is right: it blocks everywhere until fixed
 *
 * The same in pi as `/zita disputes`. Listing is open to anyone; settling is
 * for a person, so the command line refuses it in the agent's shell.
 */
import { findCheck } from "./checks.ts";
import { repoHome } from "./home.ts";
import { findGitRoot } from "./locate.ts";
import { disputeId, readDisputes, settleDispute, type Dispute, type SettleProblem, type Settler, type Verdict } from "./turn-end/disputes.ts";
import { logProvenance } from "./turn-end/provenance.ts";

/** How the command is asked for, on the command line and in pi. */
export const DISPUTES_USAGE = "disputes [--json] | disputes waive|uphold <id> <reason>";

/** The verdict each settling word gives. */
const VERDICT_OF = { waive: "waived", uphold: "upheld" } as const satisfies Record<string, Verdict>;
type SettleWord = keyof typeof VERDICT_OF;
const isSettleWord = (word: string | undefined): word is SettleWord => word === "waive" || word === "uphold";

/** What a settlement does, as the person who made it is told. */
const EFFECT: Record<Verdict, string> = {
  waived: "Its finding is a note everywhere.",
  upheld: "Its finding blocks everywhere until it is fixed, and cannot be disputed again.",
};

/** What the arguments ask for, or undefined when they are not the command's. */
export type DisputesRequest = { kind: "list"; json: boolean } | { kind: "settle"; verdict: Verdict; id: string; reason: string };

/** Reads the arguments after `disputes`. A reason may span several words. */
export function readDisputesArgs(args: readonly string[]): DisputesRequest | undefined {
  const [first, id, ...reason] = args;
  if (first === undefined) return { kind: "list", json: false };
  if (first === "--json" && args.length === 1) return { kind: "list", json: true };
  if (isSettleWord(first) && id !== undefined && reason.length > 0)
    return { kind: "settle", verdict: VERDICT_OF[first], id, reason: reason.join(" ") };
  return undefined;
}

/** One dispute as the JSON list gives it. */
export interface ListedDispute {
  id: string;
  state: Dispute["state"];
  check: string;
  /** What produced the finding. */
  source: Dispute["source"];
  title: string;
  file: string | null;
  /** The flagged code, or the message of a turn-end check's finding. */
  text: string;
  /** The agent's reason and when it disputed. */
  disputedAt: string;
  reason: string;
  settledBy: Settler | null;
  settledAt: string | null;
  settledReason: string | null;
}

function listed(dispute: Dispute): ListedDispute {
  const settled =
    dispute.state === "open"
      ? { settledBy: null, settledAt: null, settledReason: null }
      : { settledBy: dispute.settledBy, settledAt: dispute.settledAt, settledReason: dispute.settledReason };
  return {
    id: disputeId(dispute),
    state: dispute.state,
    check: dispute.check,
    source: dispute.source,
    title: dispute.title,
    file: dispute.file === "" ? null : dispute.file,
    text: dispute.text,
    disputedAt: dispute.time,
    reason: dispute.reason,
    ...settled,
  };
}

const DAY = "YYYY-MM-DD".length;
const name = (check: string) => {
  const found = findCheck(check);
  return found === undefined ? "" : ` ${found.name}`;
};
/** Open first, then upheld, then waived. */
const ORDER: Record<Dispute["state"], number> = { open: 0, upheld: 1, waived: 2 };

/** The disputes as text for a person. */
export function formatDisputes(disputes: readonly Dispute[]): string {
  if (disputes.length === 0) return "No disputes stand in this checkout.";
  const count = (state: Dispute["state"]) => disputes.filter((dispute) => dispute.state === state).length;
  const lines = [
    `Disputes in this checkout: ${String(count("open"))} open, ${String(count("upheld"))} upheld, ${String(count("waived"))} waived.`,
    "Open: not put to the agent again, a note at commit, it stops the push. Upheld: blocks everywhere, cannot be disputed again. Waived: a note everywhere.",
  ];
  for (const dispute of disputes.toSorted((left, right) => ORDER[left.state] - ORDER[right.state] || left.time.localeCompare(right.time))) {
    const place = dispute.file === "" ? "" : ` (${dispute.file})`;
    lines.push(
      "",
      `${disputeId(dispute)}  ${dispute.state.toUpperCase()}  ${dispute.check}${name(dispute.check)}${place}`,
      `  finding: ${dispute.title}: ${dispute.text}`,
      `  disputed by the agent ${dispute.time.slice(0, DAY)}: “${dispute.reason}”`,
    );
    if (dispute.state !== "open")
      lines.push(`  ${dispute.state} by the ${dispute.settledBy} ${dispute.settledAt.slice(0, DAY)}: “${dispute.settledReason}”`);
  }
  lines.push("", "Settle one with `zita disputes waive <id> <reason>` or `zita disputes uphold <id> <reason>`; a settled one can be settled again.");
  return lines.join("\n");
}

/** Why a person's settlement was refused. */
function describeProblem(problem: SettleProblem): string {
  switch (problem.kind) {
    case "unknown":
      return `No dispute ${problem.id} stands in this checkout. \`zita disputes\` lists them.`;
    case "no-reason":
      return "A settlement needs a reason.";
    case "changed":
      return `Dispute ${problem.id} changed while it was being settled. \`zita disputes\` lists it as it is now.`;
  }
}

/**
 * Runs `disputes` for the checkout holding `cwd`, as a person: lists the
 * disputes, or settles one. Returns what to print, or why it cannot run.
 */
export async function runDisputes(cwd: string, request: DisputesRequest): Promise<{ text: string } | { error: string }> {
  const gitRoot = await findGitRoot(cwd);
  if (gitRoot === null) return { error: `${cwd} is not inside a git repo: there are no disputes for it.` };
  const stateDir = repoHome(gitRoot);
  if (request.kind === "list") {
    const disputes = await readDisputes(stateDir);
    return { text: request.json ? JSON.stringify(disputes.map(listed), null, 2) : formatDisputes(disputes) };
  }
  const result = await settleDispute(stateDir, request.id, { verdict: request.verdict, by: "person", reason: request.reason }, await logProvenance(gitRoot, stateDir));
  if ("problem" in result) return { error: describeProblem(result.problem) };
  const { settled } = result;
  return { text: `Dispute ${request.id} (${settled.check}${settled.file === "" ? "" : `, ${settled.file}`}) is ${settled.state}. ${EFFECT[request.verdict]}` };
}
