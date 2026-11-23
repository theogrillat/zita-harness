import { resolve } from "node:path";
import { readConfig, type ZitaConfig } from "./config.ts";
import { findGitRoot, findZitaDir } from "./locate.ts";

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
