import { createHash } from "node:crypto";
import type { Repo } from "./repo.ts";

/**
 * What a turn-end run saw: the change it judged, and the findings that send
 * the agent back: the blocking ones, the verdicts a judge gave in that run,
 * and the non-blocking ones the agent has not decided.
 */
export interface TurnEndRun {
  change: string;
  sendsBack: readonly string[];
}

/** The change as one value: every changed file and what it holds now. */
export function fingerprintOf(repo: Repo): string {
  const files = repo.changedFiles
    .map((file) => [file.path, file.kind, repo.read(file.path)] as const)
    .toSorted(([first], [second]) => first.localeCompare(second));
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}

/**
 * Whether a run only repeats the one before it: the same change, and no
 * finding that sends the agent back that was not raised then. The agent has
 * read every one of these and changed nothing, so sending it back again would
 * only repeat the message.
 */
export function isRepeat(last: TurnEndRun | null, now: TurnEndRun): boolean {
  return last !== null && last.change === now.change && now.sendsBack.every((finding) => last.sendsBack.includes(finding));
}
