/**
 * `zita check <stage>`: the checks a git hook runs at commit or push.
 *
 * It runs the same engine as the turn end, on the same change (the working
 * tree against where the branch left the default branch). A blocking finding
 * stops the commit or the push: the command prints every finding and how to
 * fix them, and exits 1. With no `.zita/`, it does nothing.
 *
 * Only what the change made can block: the baseline takes the old findings
 * out, and the command prints, never blocking, the drift, the findings of a
 * stale or unrecorded check, and the checks that could not run on the base
 * commit.
 */
import { existsSync } from "node:fs";
import { repoHome } from "./home.ts";
import { readManifest } from "./manifest.ts";
import { liveSessions } from "./zone-records.ts";
import { describeZonesOff, effectiveZones } from "./zones.ts";
import { describeStatus, resolveStatus } from "./status.ts";
import { describeBaseRunEvent, type BaseRunEvent } from "./turn-end/base-run-progress.ts";
import { describeWhen, readPushRun, writePushRun } from "./push-run.ts";
import { checkChange, reusable } from "./turn-end/check-change.ts";
import { sharedBaseRuns } from "./turn-end/base-run.ts";
import { showFinding, type CheckFinding } from "./turn-end/findings.ts";
import { logRun } from "./turn-end/log.ts";
import { timeline, type Timeline } from "./progress.ts";
import { logProvenance } from "./turn-end/provenance.ts";
import { describeNoBaseline, describeSorted } from "./turn-end/ratchet.ts";
import type { CheckRun, Stage } from "./turn-end/run.ts";

/** The stages a git hook runs, by the hook that runs them. */
export const HOOK_STAGES = { "pre-commit": "commit", "pre-push": "push" } as const satisfies Record<string, Stage>;
export type HookStage = (typeof HOOK_STAGES)[keyof typeof HOOK_STAGES];

export interface Output {
  out: (text: string) => void;
  err: (text: string) => void;
}

const list = (findings: readonly CheckFinding[]) => findings.map((finding) => `- ${showFinding(finding)}`);
const plural = (count: number, word: string) => `${String(count)} ${word}${count === 1 ? "" : "s"}`;

function howToFix(stage: HookStage): string[] {
  return [
    "How to fix them:",
    "- Each one ends with `→ skill › Section`. That section of the zita skill says how to change the code; in a pi session with zita, the agent has the skill.",
    "- Don't look at how a finding was produced. The skill section is the answer.",
    `- Fix them, then ${stage === "commit" ? "stage the fix and commit" : "commit the fix and push"} again.`,
    "- If one looks wrong, leave the code as it is and raise it with whoever keeps the repo's .zita/.",
    "- A finding the agent disputed in a pi session shows its dispute under it. An open dispute stops the push, and an upheld one stops every stage: you decide. `zita disputes` lists them; `zita disputes waive <id> <reason>` makes one a note, `zita disputes uphold <id> <reason>` sends it back to be fixed.",
  ];
}

/** With `--timings`, what the run on the base commit says besides its steps: each phase as it begins, the copy of the commit first, and its end. */
function describeBaseRunPhase(event: BaseRunEvent): string | null {
  if (event.kind === "phase") return `zita check: the run on the base commit begins ${event.phase}`;
  if (event.kind === "ended") return "zita check: the run on the base commit, or the wait for it, ended";
  return null;
}

/** Whether a push run may be kept for the next push: one that ran whole, and whose run on the base commit failed nowhere, so the next push does not keep that failure. */
function keepable(run: CheckRun): boolean {
  return reusable(run) && (run.baseline?.kind !== "sorted" || run.baseline.baseRunFailed.length === 0);
}

/**
 * Runs the checks of `stage` for the `.zita/` found from `dir`. Returns the
 * exit code. A run on a copy of the base commit tells `tellBaseRun` what it
 * does; by default it is said on stderr.
 *
 * A push takes over the last push run of the checkout when the change, the
 * checks, the repo's `.zita/` and zita's version are the same, whatever the
 * base commit: it runs no check, says so, and reads only the disputes anew.
 *
 * With `timings`, it also says on stderr when each step starts and ends, how
 * far into the run, and ends with the whole run's time and its longest steps:
 * where the time of a slow run goes. The findings and the exit code are the same.
 */
export async function checkStage(
  stage: HookStage,
  dir: string,
  output: Output,
  tellBaseRun?: (event: BaseRunEvent) => void,
  { timings = false }: { timings?: boolean } = {},
): Promise<number> {
  if (!timings) return checkStageWith(stage, dir, output, tellBaseRun, null);
  const steps = timeline(output.err);
  try {
    return await checkStageWith(stage, dir, output, tellBaseRun, steps);
  } finally {
    steps.stop();
    output.err(steps.summary().join("\n"));
  }
}

async function checkStageWith(
  stage: HookStage,
  dir: string,
  { out, err }: Output,
  tellBaseRun: ((event: BaseRunEvent) => void) | undefined,
  steps: Timeline | null,
): Promise<number> {
  // The hook names the folder that held `.zita/` when it was installed; a checkout without it has nothing to check.
  if (!existsSync(dir)) return 0;
  const status = await resolveStatus(dir);
  if (status.state === "invalid") err(`${describeStatus(status)} The ${stage} is not checked.`);
  if (status.state !== "active") return 0;

  const stateDir = repoHome(status.gitRoot);
  // A live pi session's zone override reaches the hooks through its record; a stale one is removed here.
  const zoneSessions = await liveSessions(stateDir);
  const zonesOff = describeZonesOff(effectiveZones((await readManifest(status.zitaDir)).zonesOff, zoneSessions));
  if (zonesOff.length > 0) out([`zita: ${plural(zonesOff.length, "zone")} off at this ${stage}; their checks do not run:`, ...zonesOff].join("\n"));
  // A run on a copy of the base commit says what it does on stderr, as `zita baseline` does.
  const onStderr = (event: BaseRunEvent) => {
    const line = describeBaseRunEvent("zita check", event) ?? (steps === null ? null : describeBaseRunPhase(event));
    if (line !== null) err(steps === null ? line : steps.stamp(line));
  };
  const earlier = stage === "push" ? await readPushRun(stateDir) : null;
  const checked = await checkChange(status.gitRoot, status.zitaDir, stage, { stateDir, baseRunsDir: () => sharedBaseRuns(status.gitRoot, status.zitaDir), zoneSessions, tellBaseRun: tellBaseRun ?? onStderr, earlier: earlier?.found, progress: steps ?? undefined });
  if (checked === null) return 0;
  const { run, size, found } = checked;
  if (earlier !== null && found?.key === earlier.found.key) err(`zita: ${stage} checks reused from ${describeWhen(earlier.at)} (same change, checks unchanged)`);
  else if (stage === "push" && found !== undefined && keepable(run))
    // Not kept, the next push runs the checks again: a failed write never stops this one.
    await writePushRun(stateDir, { at: new Date(), found }).catch(() => undefined);
  const provenance = await logProvenance(status.gitRoot, stateDir);
  // A check that cannot run here is said, never silently skipped.
  if (run.unavailable.length > 0)
    out([`zita: ${plural(run.unavailable.length, "check")} did not run at this ${stage}:`, ...run.unavailable.map((off) => `- ${off.check}: ${off.reason}`)].join("\n"));
  // Nor is a project a check skips: it ran elsewhere, and is off there.
  const partly = run.partly ?? [];
  if (partly.length > 0) out([`zita: ${plural(partly.length, "check")} ran in part at this ${stage}:`, ...partly.map((off) => `- ${off.check}: ${off.reason}`)].join("\n"));
  // What the baseline kept out of the run, each case with what a person can do about it.
  for (const block of describeSorted(run.baseline)) out(block);
  const blocking = run.findings.filter((finding) => finding.blocking);
  const others = run.findings.filter((finding) => !finding.blocking);
  if (blocking.length === 0) {
    await logRun(stateDir, provenance, { stage, size, run, outcome: others.length > 0 ? "recorded" : "clean" });
    if (others.length > 0) out([`zita: the ${stage} checks passed, with ${plural(others.length, "note")}:`, ...list(others)].join("\n"));
    return 0;
  }
  await logRun(stateDir, provenance, { stage, size, run, outcome: "blocked" });
  const noBaseline = describeNoBaseline(run.baseline);
  err(
    [
      `zita stopped the ${stage}: the checks found ${plural(blocking.length, "blocking problem")}.`,
      ...(noBaseline === null ? [] : [noBaseline]),
      ...list(blocking),
      ...(others.length > 0 ? ["", "Also found, not blocking:", ...list(others)] : []),
      "",
      ...howToFix(stage),
    ].join("\n"),
  );
  return 1;
}
