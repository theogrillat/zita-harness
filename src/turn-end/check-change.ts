import { changeSize } from "./checks/ctx-1-change-size.ts";
import { gitRepo } from "./git-repo.ts";
import { fingerprintOf } from "./repeat.ts";
import type { Repo } from "./repo.ts";
import { withToolbox } from "./toolbox.ts";
import { CHECK_FAILED, checksOf, failedFinding, runChecks, type CheckRun, type Stage } from "./run.ts";
import type { BlockingOverrides } from "../blocking.ts";
import { CODE_SCANS, runCodeScans, type CodeLoader } from "../code-scans/run.ts";
import { codeSettings, readConfig, type CodeSettings } from "../config.ts";
import { readManifest } from "../manifest.ts";
import { readRoleMap } from "../roles.ts";

/** What the checks of one stage found on the change. */
export interface CheckedChange {
  run: CheckRun;
  size: { files: number; lines: number };
  /** The change as one value; `unread` when git could not read it. */
  fingerprint: string;
}

/** Reads the change. When git cannot, every applied check is a blocking finding that says it did not run. */
function readChange(gitRoot: string, base: string, ids: readonly string[]): Repo | CheckRun {
  try {
    return gitRepo(gitRoot, base);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ran: [...ids],
      roleNotMapped: [],
      unavailable: [],
      findings: ids.map((check) => failedFinding(check, `the change could not be read (${reason})`)),
    };
  }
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

/** The repo's library names for the code scans; none when `zita.json` cannot be read. */
async function readCodeSettings(zitaDir: string): Promise<CodeSettings> {
  const config = await readConfig(zitaDir);
  return codeSettings(config.ok ? config.config : null);
}

/**
 * The one engine behind the turn end and the git hooks: reads the repo's
 * statuses and role map, reads the change, and runs the stage's checks whose
 * ID is `applied` (the git checks and the tool checks), then the code scans,
 * with the repo's blocking overrides. Null when no such check exists or the
 * change is empty: nothing ran. The tools write their reports in a folder
 * under `stateDir`, zita's folder for the checkout. `loadCode` is where the
 * code scans get the parsed code.
 */
export async function checkChange(gitRoot: string, zitaDir: string, stage: Stage, stateDir: string, loadCode?: CodeLoader): Promise<CheckedChange | null> {
  const [manifest, roles, settings] = await Promise.all([readManifest(zitaDir), readRoleMap(zitaDir), readCodeSettings(zitaDir)]);
  const checks = checksOf(stage);
  const applied = [...checks, ...CODE_SCANS].map((check) => check.id).filter((id) => manifest.applied.has(id));
  if (applied.length === 0) return null;

  const change = readChange(gitRoot, roles.base, applied);
  if (!("read" in change)) return { run: change, size: { files: 0, lines: 0 }, fingerprint: "unread" };
  if (change.changedFiles.length === 0) return null;
  const run = await withToolbox({ base: roles.base, gitRoot, roles, applied: manifest.applied, stateDir }, (tools) => runChecks(change, tools, checks));
  const code = runCodeScans(change, roles, manifest.applied, settings, failedFinding, loadCode);
  const merged: CheckRun = {
    ...run,
    ran: [...run.ran, ...code.ran],
    roleNotMapped: [...run.roleNotMapped, ...code.roleNotMapped],
    ...(code.notTypeScript.projects.length > 0 ? { notTypeScript: code.notTypeScript } : {}),
    findings: [...run.findings, ...code.findings],
  };
  return { run: withOverrides(merged, manifest.overrides), size: changeSize(change), fingerprint: fingerprintOf(change) };
}
