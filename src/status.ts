import { resolve } from "node:path";
import { readConfig, type ZitaConfig } from "./config.ts";
import { findGitRoot, findZitaDir } from "./locate.ts";
import type { Applied, Shadow } from "./skills.ts";

/** Whether zita is active for a working directory, and why. */
export type ZitaStatus =
  | { state: "no-repo"; cwd: string }
  | { state: "no-zita"; cwd: string; gitRoot: string }
  | { state: "invalid"; cwd: string; gitRoot: string; zitaDir: string; file: string; problem: string }
  | { state: "active"; cwd: string; gitRoot: string; zitaDir: string; config: ZitaConfig };

/** Resolves zita's status for `cwd`. Reads only; never writes. */
export async function resolveStatus(cwd: string): Promise<ZitaStatus> {
  const dir = resolve(cwd);
  const gitRoot = await findGitRoot(dir);
  if (gitRoot === null) return { state: "no-repo", cwd: dir };

  const zitaDir = await findZitaDir(dir, gitRoot);
  if (zitaDir === null) return { state: "no-zita", cwd: dir, gitRoot };

  const result = await readConfig(zitaDir);
  if (!result.ok) return { state: "invalid", cwd: dir, gitRoot, zitaDir, file: result.file, problem: result.problem };
  return { state: "active", cwd: dir, gitRoot, zitaDir, config: result.config };
}

/** The text `/zita` shows for a status. */
export function describeStatus(status: ZitaStatus): string {
  switch (status.state) {
    case "no-repo":
      return `zita is off: ${status.cwd} is not inside a git repo.`;
    case "no-zita":
      return `zita is off: no .zita/ directory between ${status.cwd} and the git root ${status.gitRoot}.`;
    case "invalid":
      return `zita is off: ${status.file} is invalid: ${status.problem}`;
    case "active":
      return `zita is active: using ${status.zitaDir}`;
  }
}

/** The line `/zita` shows for one served skill: whether it carries the repo's applied part. */
export function describeSkill(name: string, applied: Applied): string {
  switch (applied.kind) {
    case "applied":
      return `skill ${name}: paradigm, then the applied part from ${applied.file}`;
    case "missing":
      return `skill ${name}: paradigm only, no applied part at ${applied.file}`;
    case "invalid":
      return `skill ${name}: paradigm only, ${applied.file} is invalid: ${applied.problem}`;
  }
}

/** The warning for a served skill that another skill of the same name hides. */
export function describeShadow(shadow: Shadow): string {
  return `zita: skill ${shadow.name} is shadowed by ${shadow.by}. pi loads that one instead of zita's; remove it to get zita's.`;
}
