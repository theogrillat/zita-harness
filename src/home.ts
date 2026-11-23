import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

/**
 * zita's one folder on the machine: `$ZITA_HOME`, else `$PI_CODING_AGENT_DIR/zita`,
 * else `~/.pi/agent/zita`. Never inside a repo.
 */
export function zitaHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env["ZITA_HOME"]) return resolve(env["ZITA_HOME"]);
  if (env["PI_CODING_AGENT_DIR"]) return join(resolve(env["PI_CODING_AGENT_DIR"]), "zita");
  return join(homedir(), ".pi", "agent", "zita");
}

/** A readable, stable key for a repo: its folder name as a slug, then a short hash of its git root path. */
export function repoKey(gitRoot: string): string {
  const root = resolve(gitRoot);
  const slug =
    basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "repo";
  const hash = createHash("sha256").update(root).digest("hex").slice(0, 12);
  return `${slug}-${hash}`;
}

/** The folder zita keeps for one repo on the machine: `<zitaHome>/repos/<key>/`. */
export function repoHome(gitRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(zitaHome(env), "repos", repoKey(gitRoot));
}
