#!/usr/bin/env node
/**
 * zita's command line:
 *
 *   zita test-rules              runs each rule in `.zita/rules/` on its own examples
 *   zita hooks install           installs zita's pre-commit and pre-push hooks in this checkout
 *   zita hooks uninstall         removes them and puts back the hooks that were there
 *   zita check <commit|push> [dir]  runs a stage's checks; the hooks call it
 *   zita roles <file>            shows what a role map (proposed, or `.zita/roles.json`) does to this repo
 *   zita statuses <file>         shows a manifest (proposed, or `.zita/checks.json`) beside the evidence, by skill
 *   zita findings [--since=YYYY-MM-DD]  summarises this checkout's findings log, by skill and check
 *
 * Each finds `.zita/` from the working directory (or `dir`) the same way the
 * extension does. Exit codes:
 *
 * - test-rules: 1 when a rule is refused, does not flag an example it should,
 *   or flags one it should accept; 0 when every rule passes.
 * - hooks: 1 when zita is off here or a hook could not be installed or
 *   removed; 0 otherwise.
 * - check: 1 when a blocking finding stops the commit or the push; 0
 *   otherwise, also when zita is off.
 * - roles: 1 when there is no `.zita/` here or the map is missing or
 *   invalid; 0 otherwise.
 * - statuses: 1 when there is no `.zita/` here, the manifest is missing or
 *   invalid, or `/zita status` would flag it; 0 otherwise.
 * - findings: 1 when the start date is not a day or the folder is in no
 *   git repo; 0 otherwise, also when the log is empty. It never writes.
 * - anything else prints the usage and exits 2.
 */
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gatherEvidence } from "./check-evidence.ts";
import { CHECKS } from "./checks.ts";
import { projectsNotTypeScript } from "./code-scans/typescript.ts";
import { FINDINGS_USAGE, summarizeFindings } from "./findings-summary.ts";
import { checkStage, type HookStage } from "./gate.ts";
import { installHooks, uninstallHooks } from "./hooks.ts";
import { loadLint } from "./lint.ts";
import { findGitRoot, findZitaDir } from "./locate.ts";
import { previewManifest } from "./manifest-preview.ts";
import { readManifestFile } from "./manifest.ts";
import { loadReviewers } from "./reviews/reviewers.ts";
import { previewRoleMap, type RepoEnforcers } from "./role-preview.ts";
import { listRepoFiles, readRoleMap, readRoleMapFile } from "./roles.ts";
import { describeRefusal, loadRules, testRule, type FixtureFailure } from "./rules.ts";
import { describeStatus, resolveStatus } from "./status.ts";
import { PACKAGE_ROOT } from "./tools.ts";
import { unavailableChecks } from "./turn-end/run.ts";

const USAGE = [
  "Usage: zita test-rules",
  "       zita hooks install | uninstall",
  "       zita check commit | push [dir]",
  "       zita roles <file>",
  "       zita statuses <file>",
  `       zita ${FINDINGS_USAGE}`,
].join("\n");
const isHookStage = (value: string | undefined): value is HookStage => value === "commit" || value === "push";

interface Output {
  out: (text: string) => void;
  err: (text: string) => void;
}

function indent(code: string): string {
  return code
    .trimEnd()
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}

function describeFailure(failure: FixtureFailure): string {
  const what =
    failure.kind === "invalid"
      ? `invalid example ${String(failure.index)} is not flagged`
      : `valid example ${String(failure.index)} is flagged`;
  return `  ${what}:\n${indent(failure.code)}`;
}

/** `zita test-rules`: every rule in the repo's `.zita/rules/` against its fixtures. Returns the exit code. */
export async function testRules(cwd: string, { out, err }: Output): Promise<number> {
  const status = await resolveStatus(cwd);
  if (status.state !== "active") {
    err(describeStatus(status));
    return status.state === "invalid" ? 1 : 0;
  }
  const set = await loadRules(status.zitaDir);
  out(`Testing the rules in ${set.dir}`);
  let failing = 0;
  for (const rule of set.rules) {
    const failures = testRule(rule);
    if (failures.length === 0) {
      out(`ok      ${rule.id} (${rule.check.id})`);
      continue;
    }
    failing += 1;
    out(`FAIL    ${rule.id} (${rule.check.id}): it no longer matches its examples`);
    for (const failure of failures) out(describeFailure(failure));
  }
  for (const refusal of set.refused) out(`REFUSED ${describeRefusal(set, refusal)}`);
  const total = set.rules.length + set.refused.length;
  out(
    `${String(total)} rule${total === 1 ? "" : "s"}: ${String(set.rules.length - failing)} pass, ${String(failing)} fail, ${String(set.refused.length)} refused.`,
  );
  return failing > 0 || set.refused.length > 0 ? 1 : 0;
}

/**
 * The `.zita/` a preview reads `what` against, with its git root; `null`,
 * after saying why, when there is none between `cwd` and the git root.
 */
async function previewTarget(cwd: string, what: string, err: Output["err"]): Promise<{ gitRoot: string; zitaDir: string } | null> {
  const gitRoot = await findGitRoot(cwd);
  const zitaDir = gitRoot === null ? null : await findZitaDir(cwd, gitRoot);
  if (gitRoot !== null && zitaDir !== null) return { gitRoot, zitaDir };
  err(`No .zita/ between ${cwd} and the git root: the ${what} has nothing to be read against. /zita align-harness creates it.`);
  return null;
}

/** The repo's reviewers, rules and lint rules; each `null` when it does not load. */
async function loadEnforcers(zitaDir: string): Promise<RepoEnforcers> {
  return {
    reviewers: await loadReviewers(zitaDir).catch(() => null),
    rules: await loadRules(zitaDir).catch(() => null),
    lint: await loadLint(zitaDir),
  };
}

/**
 * `zita roles <file>`: reads `file` as this repo's role map, through the same
 * schema as `.zita/roles.json`, and shows what it does: files and examples per
 * role, the files left with no role, the roles not mapped and the checks that
 * turns off. Writes nothing. Works while `zita.json` is invalid, so an
 * alignment can map roles before it is fixed. Returns the exit code.
 */
export async function previewRoles(cwd: string, file: string, { out, err }: Output): Promise<number> {
  const target = await previewTarget(cwd, "map", err);
  if (target === null) return 1;
  const { zitaDir } = target;
  const map = await readRoleMapFile(resolve(cwd, file), zitaDir);
  const files = map.problem === null ? await listRepoFiles(map.base) : [];
  for (const line of previewRoleMap(map, files, await loadEnforcers(zitaDir))) out(line);
  return map.problem === null ? 0 : 1;
}

/** `zita findings [--since=YYYY-MM-DD]`: the summary of this checkout's findings log. Reads it, never writes. Returns the exit code. */
export async function showFindings(cwd: string, args: readonly string[], { out, err }: Output): Promise<number> {
  const summary = await summarizeFindings(cwd, args);
  if ("error" in summary) {
    err(summary.error);
    return 1;
  }
  out(summary.text);
  return 0;
}

/**
 * `zita statuses <file>`: reads `file` as this repo's manifest, through the same
 * schema as `.zita/checks.json`, and shows each check ID's status and reason
 * beside the evidence (what would enforce it here and whether it can run),
 * grouped by skill. A missing file shows every ID undecided, with its
 * evidence. Reads the role map, reviewers, rules and lint from `.zita/`.
 * Writes nothing. Works while `zita.json` is invalid. Returns the exit code.
 */
export async function previewStatuses(cwd: string, file: string, { out, err }: Output): Promise<number> {
  const target = await previewTarget(cwd, "manifest", err);
  if (target === null) return 1;
  const { gitRoot, zitaDir } = target;
  const manifest = await readManifestFile(resolve(cwd, file));
  const roles = await readRoleMap(zitaDir);
  const files = await listRepoFiles(roles.base);
  const unavailable = await unavailableChecks({
    base: roles.base,
    gitRoot,
    roles,
    applied: new Set(CHECKS.map((check) => check.id)),
    env: process.env,
    packageRoot: PACKAGE_ROOT,
  });
  const evidence = gatherEvidence({
    roles,
    ...(await loadEnforcers(zitaDir)),
    unavailable,
    notTypeScript: projectsNotTypeScript(roles),
    hasTsConfig: files.some((path) => basename(path) === "tsconfig.json"),
  });
  const preview = previewManifest(manifest, evidence);
  for (const line of preview.lines) out(line);
  return preview.flagged ? 1 : 0;
}

/** Runs one command line. Returns the exit code. */
export async function main(args: readonly string[], cwd: string, output: Output): Promise<number> {
  const [command, ...rest] = args;
  if (command === "test-rules" && rest.length === 0) return testRules(cwd, output);
  if (command === "hooks" && rest.length === 1 && rest[0] === "install")
    return installHooks(cwd, { node: process.execPath, cli: realpathSync(fileURLToPath(import.meta.url)) }, output);
  if (command === "hooks" && rest.length === 1 && rest[0] === "uninstall") return uninstallHooks(cwd, output);
  if (command === "roles" && rest.length === 1) return previewRoles(cwd, rest[0]!, output);
  if (command === "statuses" && rest.length === 1) return previewStatuses(cwd, rest[0]!, output);
  if (command === "findings" && rest.length <= 1 && rest.every((arg) => arg.startsWith("--since=")))
    return showFindings(cwd, rest, output);
  const [stage, dir, ...extra] = rest;
  if (command === "check" && isHookStage(stage) && extra.length === 0)
    return checkStage(stage, resolve(cwd, dir ?? "."), output);
  output.err(USAGE);
  return 2;
}

const invoked = process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invoked) {
  process.exitCode = await main(process.argv.slice(2), process.cwd(), {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
  });
}
