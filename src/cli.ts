#!/usr/bin/env node
/**
 * zita's command line:
 *
 *   zita test-rules              runs each rule in `.zita/rules/` on its own examples
 *   zita hooks install           installs zita's pre-commit and pre-push hooks in this checkout
 *   zita hooks uninstall         removes them and puts back the hooks that were there
 *   zita check <commit|push> [--timings] [dir]  runs a stage's checks; the hooks call it.
 *                                `--timings` also says on stderr how long each step took
 *   zita roles <file>            shows what a role map (proposed, or `.zita/roles.json`) does to this repo
 *   zita stack <file>            shows what a stack (proposed, or `.zita/stack.json`) says of this repo's projects
 *   zita statuses <file>         shows a manifest (proposed, or `.zita/checks.json`) beside the evidence, by skill
 *   zita applied <skill> [dir]   shows a skill's applied part (proposed in a copy of `.zita/`, or `.zita/`) beside the evidence
 *   zita findings [--since=YYYY-MM-DD]  summarises this checkout's findings log, by skill and check
 *   zita report [--since=YYYY-MM-DD] [--out <file>] [--no-open] [--json]
 *                                writes one page of every repo's findings log and this repo's baseline trend, and opens it
 *   zita disputes [--json]       lists the disputes standing in this checkout
 *   zita disputes waive|uphold <id> <reason>  settles one, as a person
 *   zita baseline [--check <ID> | --shrink | --add <id> --reason <text>] [--quiet]
 *                                records what is already wrong in `.zita/baseline.json`, as a person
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
 * - stack: 1 when there is no `.zita/` here, the stack is missing or invalid,
 *   an entry would be ignored, or a config or compiler it names cannot be
 *   read; 0 otherwise, also when settings are left out.
 * - statuses: 1 when there is no `.zita/` here, the manifest is missing or
 *   invalid, or `/zita status` would flag it; 0 otherwise.
 * - applied: 1 when the skill is unknown, there is no `.zita/` here, `dir`
 *   is not a folder, or something in it would be refused, fail its fixtures
 *   or be flagged; 0 otherwise.
 * - findings: 1 when the start date is not a day or the folder is in no
 *   git repo; 0 otherwise, also when the log is empty. It never writes.
 * - report: 2 when the arguments are not the command's; 0 otherwise, also
 *   outside a git repo, with no log, or when the page could not be opened.
 *   It writes only the page.
 * - disputes: 1 when the folder is in no git repo, the dispute is unknown,
 *   or a settlement is asked in the agent's shell; 0 otherwise.
 * - baseline: 1 when it runs in the agent's shell, zita is off here, a check
 *   could not be recorded, or `--shrink` or `--add` has nothing to work on;
 *   2 when the arguments are not the command's (`--add` with no reason);
 *   0 otherwise.
 * - anything else prints the usage and exits 2.
 */
import { realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { flagLint, flagRules, previewApplied, skillChecks } from "./applied-preview.ts";
import { gatherEvidence, type Evidence } from "./check-evidence.ts";
import { CHECKS } from "./checks.ts";
import { readStack, readStackFile } from "./stack.ts";
import { previewStack } from "./stack-preview.ts";
import { BASELINE_USAGE, readBaselineArgs, runBaseline } from "./baseline-command.ts";
import { describeProgress, reportProgress, SILENT } from "./progress.ts";
import { readDisputesArgs, runDisputes, type DisputesRequest } from "./disputes-command.ts";
import { FINDINGS_USAGE, summarizeFindings } from "./findings-summary.ts";
import { checkStage, type HookStage } from "./gate.ts";
import { installHooks, uninstallHooks } from "./hooks.ts";
import { loadLint, ruffOf } from "./lint.ts";
import { findGitRoot, findZitaDir } from "./locate.ts";
import { previewManifest } from "./manifest-preview.ts";
import { describePage, readReportArgs, REPORT_USAGE, reportJson, writeReport } from "./report/command.ts";
import { readManifest, readManifestFile } from "./manifest.ts";
import { loadReviewers } from "./reviews/reviewers.ts";
import { previewRoleMap, type RepoEnforcers } from "./role-preview.ts";
import { listRepoFiles, readRoleMap, readRoleMapFile, type RoleMap } from "./roles.ts";
import { describeRefusal, loadRules, testRule, type FixtureFailure } from "./rules.ts";
import { findSkill, readApplied, SKILLS } from "./skills.ts";
import { describeStatus, resolveStatus } from "./status.ts";
import { PACKAGE_ROOT } from "./tools.ts";
import { narrowedChecks, partlyChecks, unavailableChecks } from "./turn-end/run.ts";
import { locateTypeCommands } from "./type-command.ts";

const USAGE = [
  "Usage: zita test-rules",
  "       zita hooks install | uninstall",
  "       zita check commit | push [--timings] [dir]",
  "       zita roles <file>",
  "       zita stack <file>",
  "       zita statuses <file>",
  "       zita applied <skill> [dir]",
  `       zita ${FINDINGS_USAGE}`,
  `       zita ${REPORT_USAGE}`,
  "       zita disputes [--json]",
  "       zita disputes waive | uphold <id> <reason>",
  `       zita ${BASELINE_USAGE}`,
].join("\n");

/** Set by pi in every shell it starts, the agent's included. */
const AGENT_SHELL = "PI_CODING_AGENT";
/** `zita check`'s flag that says how long each step took. */
const TIMINGS = "--timings";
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

/**
 * `zita stack <file>`: reads `file` as this repo's stack, through the same
 * schema as `.zita/stack.json` and against the projects of `.zita/roles.json`,
 * and shows what it says: per project, its language, the compiler configs it
 * is read with and how many files each includes, its compiler and its test
 * commands; the entries zita would ignore; what is not set. Writes nothing.
 * Returns the exit code.
 */
export async function previewStackFile(cwd: string, file: string, { out, err }: Output): Promise<number> {
  const target = await previewTarget(cwd, "stack", err);
  if (target === null) return 1;
  const roles = await readRoleMap(target.zitaDir);
  const stack = await readStackFile(resolve(cwd, file), roles);
  const preview = await previewStack(stack, roles, stack.problem === null ? await listRepoFiles(roles.base) : [], process.env);
  for (const line of preview.lines) out(line);
  return preview.flagged ? 1 : 0;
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
 * `zita report`: writes the report's page in zita's folder (or `--out`),
 * prints where, and opens it; with `--json`, prints its data and writes no
 * page. Reads the logs and the baseline's history, never writes them. Like
 * `zita findings`, it runs in the agent's shell too. Returns the exit code.
 */
export async function showReport(cwd: string, args: readonly string[], { out, err }: Output): Promise<number> {
  const request = readReportArgs(args);
  if ("problem" in request) {
    err(request.problem);
    return 2;
  }
  out(request.kind === "json" ? await reportJson(cwd, request) : describePage(await writeReport(cwd, request)));
  return 0;
}

/**
 * `zita disputes`: lists this checkout's disputes, or settles one as a
 * person. A settlement is refused in the agent's shell: only a person settles
 * a dispute. Returns the exit code.
 */
export async function showDisputes(cwd: string, request: DisputesRequest, env: NodeJS.ProcessEnv, { out, err }: Output): Promise<number> {
  if (request.kind === "settle" && env[AGENT_SHELL] !== undefined) {
    err(
      "Refused: only a person settles a dispute, and this shell runs under pi. Run `/zita disputes waive|uphold <id> <reason>` in pi, or this command in a terminal outside pi.",
    );
    return 1;
  }
  const result = await runDisputes(cwd, request);
  if ("error" in result) {
    err(result.error);
    return 1;
  }
  out(result.text);
  return 0;
}

/**
 * `zita baseline`: records what is already wrong in `.zita/baseline.json`.
 * Refused in the agent's shell: only a person writes the baseline, so the
 * agent cannot make room for its own code. Returns the exit code.
 */
export async function recordBaseline(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv, { out, err }: Output): Promise<number> {
  const read = readBaselineArgs(args);
  if ("problem" in read) {
    err(read.problem);
    return 2;
  }
  if (env[AGENT_SHELL] !== undefined) {
    err("Refused: only a person writes the baseline, and this shell runs under pi. Run `/zita baseline` in pi, or this command in a terminal outside pi.");
    return 1;
  }
  // What it is doing goes to stderr as it goes; the summary, on stdout, is the same with or without it.
  const progress = read.quiet ? null : reportProgress((event) => err(`zita baseline: ${describeProgress(event)}`));
  try {
    const result = await runBaseline(cwd, read.request, progress ?? SILENT);
    if ("error" in result) {
      err(result.error);
      return 1;
    }
    out(result.text);
    return 0;
  } finally {
    progress?.stop();
  }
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
  const evidence = await evidenceHere(gitRoot, zitaDir, roles, await loadEnforcers(zitaDir));
  const preview = previewManifest(manifest, evidence);
  for (const line of preview.lines) out(line);
  return preview.flagged ? 1 : 0;
}

/** The evidence for every check ID in this repo, with `enforcers` as the repo's reviewers, rules and lint. */
async function evidenceHere(gitRoot: string, zitaDir: string, roles: RoleMap, enforcers: RepoEnforcers): Promise<Evidence[]> {
  const stack = await readStack(zitaDir, roles);
  const where = {
    base: roles.base,
    gitRoot,
    roles,
    stack,
    applied: new Set(CHECKS.map((check) => check.id)),
    env: process.env,
    packageRoot: PACKAGE_ROOT,
  };
  return gatherEvidence({
    roles,
    ...enforcers,
    unavailable: await unavailableChecks(where),
    narrowed: await narrowedChecks(where),
    offIn: await partlyChecks(where),
    stack,
    typeCommands: await locateTypeCommands(where),
  });
}

/**
 * `zita applied <skill> [dir]`: one skill's applied part (its applied text,
 * the rules, lint rules and reviewer notes on its check IDs, and their
 * statuses) read from `dir`, a folder shaped like `.zita/` (a copy holding a
 * proposal; `.zita/` itself by default), beside the evidence. Runs each
 * rule's fixtures, and each rule and lint rule on the repo's code, to show
 * where the repo goes against the paradigm today. Reads the role map from
 * the repo's `.zita/`. Writes nothing. Returns the exit code.
 */
export async function previewAppliedPart(cwd: string, name: string, dirArg: string | undefined, { out, err }: Output): Promise<number> {
  const skill = findSkill(name);
  if (skill === undefined) {
    err(`${name} is not a zita skill. The skills: ${SKILLS.map((known) => known.name).join(", ")}.`);
    return 1;
  }
  const target = await previewTarget(cwd, "applied part", err);
  if (target === null) return 1;
  const { gitRoot, zitaDir } = target;
  const dir = dirArg === undefined ? zitaDir : resolve(cwd, dirArg);
  if (!(await stat(dir).then((info) => info.isDirectory(), () => false))) {
    err(`${dir} is not a folder: give a copy of .zita/ holding the proposal, or leave it out to read .zita/.`);
    return 1;
  }
  const roles = await readRoleMap(zitaDir);
  const files = await listRepoFiles(roles.base);
  const rules = await loadRules(dir);
  // A proposal copied elsewhere still runs the repo's own ruff.
  const lint = await loadLint(dir, { root: roles.base });
  const reviewers = await loadReviewers(dir).catch((error: unknown) => ({ problem: error instanceof Error ? error.message : String(error) }));
  const ids = new Set(skillChecks(skill).map((check) => check.id));
  const preview = previewApplied({
    skill,
    dir,
    roles,
    applied: await readApplied(dir, skill),
    manifest: await readManifest(dir),
    reviewers,
    rules,
    lint,
    evidence: await evidenceHere(gitRoot, zitaDir, roles, { reviewers: "problem" in reviewers ? null : reviewers, rules, lint }),
    flags: {
      rules: await flagRules(rules.rules.filter((rule) => ids.has(rule.check.id)), roles, files),
      lint: await flagLint(lint.rules.filter((rule) => ids.has(rule.check.id)), roles, files, ruffOf(lint)),
    },
  });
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
  if (command === "stack" && rest.length === 1) return previewStackFile(cwd, rest[0]!, output);
  if (command === "statuses" && rest.length === 1) return previewStatuses(cwd, rest[0]!, output);
  if (command === "applied" && (rest.length === 1 || rest.length === 2)) return previewAppliedPart(cwd, rest[0]!, rest[1], output);
  if (command === "findings" && rest.length <= 1 && rest.every((arg) => arg.startsWith("--since=")))
    return showFindings(cwd, rest, output);
  if (command === "report") return showReport(cwd, rest, output);
  const disputes = command === "disputes" ? readDisputesArgs(rest) : undefined;
  if (disputes !== undefined) return showDisputes(cwd, disputes, process.env, output);
  if (command === "baseline") return recordBaseline(cwd, rest, process.env, output);
  const timings = rest.includes(TIMINGS);
  const [stage, dir, ...extra] = rest.filter((arg) => arg !== TIMINGS);
  if (command === "check" && isHookStage(stage) && extra.length === 0)
    return checkStage(stage, resolve(cwd, dir ?? "."), output, undefined, { timings });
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
