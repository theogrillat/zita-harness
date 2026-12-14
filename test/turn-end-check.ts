/**
 * The turn-end engine, run in this process on a temporary repo, outside pi:
 * what the command seam used to reach through `zita check commit|push`, which
 * is gone. It reads the change, runs every applied check, sorts the findings
 * by the baseline, reads the disputes and logs the run, as a turn end does.
 * What it found is shown with the same lines a turn end gives the developer.
 */
import { describeZonesOff, effectiveZones } from "../src/zones.ts";
import { readManifest } from "../src/manifest.ts";
import { repoHome } from "../src/home.ts";
import { resolveStatus } from "../src/status.ts";
import { sharedBaseRuns } from "../src/turn-end/base-run.ts";
import { describeBaseRunEvent } from "../src/turn-end/base-run-progress.ts";
import { checkChange } from "../src/turn-end/check-change.ts";
import { showFinding, type CheckFinding } from "../src/turn-end/findings.ts";
import { logRun } from "../src/turn-end/log.ts";
import { logProvenance } from "../src/turn-end/provenance.ts";
import { describeNoBaseline, describeSorted } from "../src/turn-end/ratchet.ts";
import type { CheckRun } from "../src/turn-end/run.ts";

/** What one turn-end run found: whether a finding blocks, and every line a person is shown. */
export interface TurnEndCheck {
  blocked: boolean;
  /** Every line shown, one block per kind, in the order a turn end gives them. Empty when nothing is shown. */
  text: string;
  /** The run, or null when nothing ran: zita is off, no check applies, or the change is empty. */
  run: CheckRun | null;
  /** What the run on a copy of the base commit said as it went, one line per event, as `zita baseline` says it. */
  baseRun: string[];
}

const list = (findings: readonly CheckFinding[]) => findings.map((finding) => `- ${showFinding(finding)}`);
const plural = (count: number, word: string) => `${String(count)} ${word}${count === 1 ? "" : "s"}`;

/**
 * Runs the turn-end checks for the `.zita/` found from `dir`, with `env` in
 * place of the process's own variables meanwhile: zita's folder, git's
 * config. The run is logged in the checkout's findings log.
 */
export async function checkAtTurnEnd(dir: string, env: NodeJS.ProcessEnv, onBaseRun: (line: string) => void = () => undefined): Promise<TurnEndCheck> {
  const saved = { ...process.env };
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  try {
    return await check(dir, onBaseRun);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

async function check(dir: string, onBaseRun: (line: string) => void): Promise<TurnEndCheck> {
  const baseRun: string[] = [];
  const tellBaseRun = (event: Parameters<typeof describeBaseRunEvent>[1]) => {
    const line = describeBaseRunEvent("zita", event);
    if (line === null) return;
    baseRun.push(line);
    onBaseRun(line);
  };
  const nothing = { blocked: false, text: "", run: null, baseRun };
  const status = await resolveStatus(dir);
  if (status.state !== "active") return nothing;
  const stateDir = repoHome(status.gitRoot);
  const checked = await checkChange(status.gitRoot, status.zitaDir, "turn-end", {
    stateDir,
    baseRunsDir: () => sharedBaseRuns(status.gitRoot, status.zitaDir),
    tellBaseRun,
  });
  if (checked === null) return nothing;
  const { run, size } = checked;
  const blocks: string[] = [];
  const zonesOff = describeZonesOff(effectiveZones((await readManifest(status.zitaDir)).zonesOff, []));
  if (zonesOff.length > 0) blocks.push([`${plural(zonesOff.length, "zone")} off:`, ...zonesOff].join("\n"));
  if (run.unavailable.length > 0) blocks.push([`${plural(run.unavailable.length, "check")} did not run:`, ...run.unavailable.map((off) => `- ${off.check}: ${off.reason}`)].join("\n"));
  const partly = run.partly ?? [];
  if (partly.length > 0) blocks.push([`${plural(partly.length, "check")} ran in part:`, ...partly.map((off) => `- ${off.check}: ${off.reason}`)].join("\n"));
  blocks.push(...describeSorted(run.baseline));
  const blocking = run.findings.filter((finding) => finding.blocking);
  const others = run.findings.filter((finding) => !finding.blocking);
  const noBaseline = describeNoBaseline(run.baseline);
  if (blocking.length > 0) blocks.push([`${plural(blocking.length, "blocking finding")}:`, ...(noBaseline === null ? [] : [noBaseline]), ...list(blocking)].join("\n"));
  if (others.length > 0) blocks.push([`${plural(others.length, "note")}:`, ...list(others)].join("\n"));
  await logRun(stateDir, await logProvenance(status.gitRoot, stateDir), { stage: "turn-end", size, run, outcome: blocking.length > 0 ? "sent-back" : others.length > 0 ? "recorded" : "clean" });
  return { blocked: blocking.length > 0, text: blocks.join("\n"), run, baseRun };
}
