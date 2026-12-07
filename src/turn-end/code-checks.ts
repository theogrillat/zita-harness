/**
 * The per-edit checks, run again at the gates: the repo's rules, its mapped
 * lint rules and the type check, on what the change touched.
 *
 * The per-edit run only sees pi's write and edit tools. A formatter, a
 * script, a file move or a commit by hand never passes through it, so each
 * gate (turn end, commit, push) runs these again on the change itself, with
 * the same rule reader and lint mapping. Rules and lint read the files the
 * change touched. The type check reads the whole project of each changed
 * file, among the configs `.zita/stack.json` names, and every one of them when
 * the change touches a shared package, a compiler config or a lockfile the
 * stack lists. A project whose checker is the repo's own program is checked
 * by the command the stack names for it (`type-command.ts`). The LLM reviewers
 * never run here.
 */
import { basename, join, posix, relative } from "node:path";
import { flaggedCode, named, type CheckFinding, type CodeSource } from "./findings.ts";
import type { Repo } from "./repo.ts";
import { CHECK_FAILED, type CheckRun } from "./run.ts";
import { blocks } from "../blocking.ts";
import { lintKey, LintEngine, lintOff, lintRoleNotMapped, loadLint, matchingLint, ruffOf, type LintRule, type Ruff } from "../lint.ts";
import { findMatches, loadRules, matchingRules, MAX_RULE_FINDINGS, ruleRoleNotMapped, type Rule } from "../rules.ts";
import type { RoleMap } from "../roles.ts";
import { typeScriptOff } from "../code-scans/stack.ts";
import { isLockfile, manifestsOf, readStack, STACK_FILE, typedProjects, type Stack, type TypedProject } from "../stack.ts";
import { isTypeScriptFile, TYPE_CHECK, TypeCheck } from "../type-check.ts";
import { PHASES, SILENT, type Phase, type Progress } from "../progress.ts";
import type { Thresholds } from "../thresholds.ts";
import { locateTypeCommands, runTypeCommand, typeCheckReach, typeCommandsSkipped, type LocatedTypeCommand } from "../type-command.ts";

/** What runs again at a gate: the applied rules and lint rules whose roles are mapped and linter found, and whether BLD-1 is applied. */
export interface CodeChecks {
  rules: readonly Rule[];
  lint: readonly LintRule[];
  /** The repo's ruff, for the ruff rules in `lint`; `null` when no mapping names ruff or it is unavailable. */
  ruff: Ruff | null;
  /** The applied lint rules whose roles are mapped but whose linter is unavailable, with why. */
  lintOff: readonly { rule: LintRule; reason: string }[];
  /**
   * Whether BLD-1 is applied, and what it reads: the projects the stack says
   * are TypeScript, or why it reads none as TypeScript; and each project a
   * command of the repo's checks, with its command or why it is off there.
   */
  types:
    | { kind: "not applied" }
    | { kind: "applied"; typescript: { kind: "off"; reason: string } | { kind: "on"; projects: readonly TypedProject[] }; commands: readonly LocatedTypeCommand[] };
  /** The repo's stack: its lockfiles and its npm manifests say when a change reaches every project. */
  stack: Stack;
  /** The repo's thresholds: the time limits of its type and lint commands. */
  thresholds: Thresholds;
}

/** Reads the repo's rules and lint mapping through the per-edit readers, keeping what may run. */
export async function loadCodeChecks(zitaDir: string, roles: RoleMap, applied: ReadonlySet<string>, thresholds: Thresholds): Promise<CodeChecks> {
  const [ruleSet, lintSet, stack] = await Promise.all([loadRules(zitaDir), loadLint(zitaDir), readStack(zitaDir, roles)]);
  // One pass: each eligible lint rule either runs or is off with its linter's reason.
  const lint: LintRule[] = [];
  const off: { rule: LintRule; reason: string }[] = [];
  for (const rule of lintSet.rules) {
    if (!applied.has(rule.check.id) || lintRoleNotMapped(rule, roles)) continue;
    const reason = lintOff(rule, lintSet);
    if (reason === null) lint.push(rule);
    else off.push({ rule, reason });
  }
  return {
    rules: ruleSet.rules.filter((rule) => applied.has(rule.check.id) && !ruleRoleNotMapped(rule, roles)),
    lint,
    ruff: ruffOf(lintSet),
    lintOff: off,
    types: applied.has(TYPE_CHECK.id) ? typesOf(stack, roles, await locateTypeCommands({ stack, roles, env: process.env })) : { kind: "not applied" },
    stack,
    thresholds,
  };
}

/** Why a TypeScript file is not type-checked where every project is in another language. */
const NO_TYPESCRIPT = `no project is TypeScript in .zita/${STACK_FILE}`;

function typesOf(stack: Stack, roles: RoleMap, commands: readonly LocatedTypeCommand[]): CodeChecks["types"] {
  const noTypeScript = typeScriptOff(stack, roles, NO_TYPESCRIPT);
  if (noTypeScript === null) return { kind: "applied", typescript: { kind: "on", projects: typedProjects(stack, roles) }, commands };
  // Why nothing at all is read, by the stack's settings; or, when a command checks a project, why no TypeScript is.
  return { kind: "applied", typescript: { kind: "off", reason: typeCheckReach(stack, roles).off ?? noTypeScript }, commands };
}

/**
 * Why the type check cannot speak for the repo here, so a baseline does not
 * record it as clean: it reads no project, or the program of a project's type
 * command is not on this machine. Null when it can.
 */
export function typesNotRun(types: CodeChecks["types"]): string | null {
  if (types.kind === "not applied") return null;
  const missing = types.commands.flatMap((command) => (command.kind === "missing" ? [command.reason] : []));
  if (missing.length > 0) return missing.join("; ");
  return types.typescript.kind === "on" || types.commands.some((command) => command.kind === "ready") ? null : types.typescript.reason;
}

/** The check IDs the rules, lint and type check may report under; a lint rule whose linter is unavailable, and a type check with no project to read, included: they report that they did not run. */
export function codeCheckIds(checks: CodeChecks): string[] {
  const lint = [...checks.lint, ...checks.lintOff.map(({ rule }) => rule)];
  return [...new Set([...checks.rules, ...lint].map((rule) => rule.check.id)), ...(checks.types.kind === "not applied" ? [] : [TYPE_CHECK.id])];
}

/** Where a type error's finding sends the agent for the fix. */
const FIX = `${TYPE_CHECK.skill} › Fixing, not passing`;

/**
 * The findings of one project a command of the repo's checks: its command run
 * on the change, each error it reports a finding. None when the change gives
 * the command nothing to run.
 */
async function commandFindings(repo: Repo, roles: RoleMap, command: Extract<LocatedTypeCommand, { kind: "ready" }>, ran: Set<string>, limit: number, thresholds: Thresholds): Promise<CheckFinding[]> {
  const files = await runTypeCommand(command, repo, roles, thresholds);
  if (files === null) return [];
  ran.add(TYPE_CHECK.id);
  const where = `${command.command.checker}, ${command.project.name}`;
  const added = (path: string) => new Set(repo.addedLines.filter((line) => line.path === path).map((line) => line.line));
  return files.flatMap(({ file, errors }) => {
    // An error about the whole file has no line: it counts as on no changed line, and its finding names the file alone.
    const hits = errors.map((error) => ({ error, line: error.line ?? 0, quote: error.quote }));
    return changedFirst(hits, added(file), limit).map(({ error, ...hit }): CheckFinding => {
      const message = `${TYPE_CHECK.name}: ${error.message.replaceAll("\n", " ")}${error.code === null ? "" : ` [${error.code}]`} (${where})`;
      const { line: _line, ...unplaced } = finding("types", TYPE_CHECK.id, "type check", file, hit, message, FIX);
      return error.line === null ? unplaced : { ...unplaced, line: error.line };
    });
  });
}

/** A hit before it is a finding: where, and the flagged code. */
interface Hit {
  line: number;
  quote: string;
}

/** At most `limit` hits, those on lines the change added first, as at each edit. */
function changedFirst<T extends Hit>(hits: readonly T[], added: ReadonlySet<number>, limit: number): T[] {
  return hits
    .map((hit, index) => ({ hit, index }))
    .toSorted((left, right) => Number(added.has(right.hit.line)) - Number(added.has(left.hit.line)) || left.index - right.index)
    .slice(0, limit)
    .map(({ hit }) => hit);
}

function finding(source: CodeSource, check: string, by: string, file: string, hit: Hit, message: string, fix: string): CheckFinding {
  return { check, blocking: blocks(source, [check], new Map()), source, by, file, line: hit.line, subject: flaggedCode(hit.quote), message, fix };
}

/** The touched files that still exist, with their text and the lines the change added. */
function touchedFiles(repo: Repo): { path: string; source: string; added: ReadonlySet<number> }[] {
  return repo.changedFiles.flatMap((file) => {
    if (file.kind === "deleted") return [];
    const source = repo.read(file.path);
    if (source === null) return [];
    const added = new Set(repo.addedLines.filter((line) => line.path === file.path).map((line) => line.line));
    return [{ path: file.path, source, added }];
  });
}

function ruleFindings(repo: Repo, roles: RoleMap, rules: readonly Rule[], ran: Set<string>, limit: number): CheckFinding[] {
  const applied = new Set(rules.map((rule) => rule.check.id));
  return touchedFiles(repo).flatMap(({ path, source, added }) =>
    matchingRules(path, rules, roles, applied).flatMap((rule) => {
      ran.add(rule.check.id);
      return changedFirst(findMatches(rule, path, source), added, limit).map((hit) =>
        finding("rule", rule.check.id, rule.id, path, hit, `${rule.check.name}: ${rule.message} (rule ${rule.id}: \`${hit.quote}\`)`, rule.check.skill),
      );
    }),
  );
}

async function lintFindings(repo: Repo, roles: RoleMap, { lint: rules, ruff, thresholds }: CodeChecks, ran: Set<string>, limit: number): Promise<CheckFinding[]> {
  const applied = new Set(rules.map((rule) => rule.check.id));
  const files = touchedFiles(repo)
    .map((file) => ({ ...file, rules: matchingLint(file.path, rules, roles, applied) }))
    .filter((file) => file.rules.length > 0);
  if (files.length === 0) return [];
  const engine = new LintEngine(roles.base, rules, ruff, thresholds);
  try {
    const found: CheckFinding[] = [];
    for (const file of files) {
      const diagnostics = await engine.lint(join(roles.base, file.path), file.source);
      for (const rule of file.rules) {
        ran.add(rule.check.id);
        const hits = diagnostics.filter((diagnostic) => diagnostic.rule === lintKey(rule));
        for (const hit of changedFirst(hits, file.added, limit))
          found.push(
            finding("lint", rule.check.id, rule.name, file.path, hit, `${rule.check.name}: ${hit.message} (lint ${rule.name}: \`${hit.quote}\`)`, rule.check.skill),
          );
      }
    }
    return found;
  } finally {
    await engine.dispose();
  }
}

const COMPILER_CONFIG = /^(tsconfig.*|jsconfig)\.json$/;
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

/**
 * The folders of the repo's packages that another of its packages depends on,
 * relative to the base, read from the npm manifests the stack lists. A
 * manifest it does not list shares nothing.
 */
function sharedPackages(repo: Repo, stack: Stack, roles: RoleMap): string[] {
  const packages = manifestsOf(stack, roles)
    .filter((manifest) => manifest.format === "npm")
    .flatMap(({ path }) => {
      try {
        const data = JSON.parse(repo.read(path) ?? "") as Record<string, unknown>;
        const depends = DEPENDENCY_FIELDS.flatMap((field) => Object.keys((data[field] as Record<string, unknown> | undefined) ?? {}));
        return [{ dir: posix.dirname(path), name: typeof data["name"] === "string" ? data["name"] : null, depends }];
      } catch {
        return [];
      }
    });
  return packages
    .filter((pkg) => pkg.name !== null && packages.some((other) => other !== pkg && other.depends.includes(pkg.name!)))
    .map((pkg) => pkg.dir);
}

/** Whether `path` is inside the folder `dir`, both relative to the base. */
function within(path: string, dir: string): boolean {
  return dir === "." || path.startsWith(`${dir}/`);
}

/**
 * The projects the type check reads: the project of each changed file, and
 * every project the stack names (with those they reference) when the change
 * touches a lockfile the stack lists, a compiler config, a package another one
 * depends on, or a project another references.
 */
function projectsToCheck(repo: Repo, roles: RoleMap, types: TypeCheck, stack: Stack): string[] {
  const { base } = roles;
  const all = types.withReferences(types.named);
  const shared = sharedPackages(repo, stack, roles);
  const changed = repo.changedFiles.map((file) => file.path);
  const own = new Set(changed.flatMap((path) => types.projectsOf(join(base, path))));
  // A config the stack names, or one they reference, counts as a compiler config whatever its name.
  const configs = new Set(all);
  const everything =
    changed.some((path) => isLockfile(stack, path) || COMPILER_CONFIG.test(basename(path)) || configs.has(join(base, path)) || shared.some((dir) => within(path, dir))) ||
    [...own].some((config) => types.referencedBy(config, all).length > 0);
  return everything ? [...new Set([...all, ...own])] : [...own];
}

/** Where the type check reads, and what it may report: the role map, the projects the stack names, the session's type check, the cap per file. */
interface TypeRead {
  roles: RoleMap;
  projects: readonly TypedProject[];
  given: TypeCheck | undefined;
  limit: number;
  stack: Stack;
}

/** Every type error in one config's project, at most `limit` per file, those on added lines first. */
function configFindings(repo: Repo, base: string, types: TypeCheck, config: string, ran: Set<string>, limit: number): CheckFinding[] {
  const result = types.checkProject(config);
  if (result === null) return [];
  ran.add(TYPE_CHECK.id);
  const added = (path: string) => new Set(repo.addedLines.filter((line) => line.path === path).map((line) => line.line));
  const where = `TypeScript ${result.project.typescript.version}, ${relative(base, config) || config}`;
  return result.files.flatMap(({ file, errors }) => {
    const path = relative(base, file);
    return changedFirst(errors, added(path), limit).map((error) =>
      finding("types", TYPE_CHECK.id, "type check", path, error, `${TYPE_CHECK.name}: ${error.code} ${error.message.replaceAll("\n", " ")} (${where})`, FIX),
    );
  });
}

/** The type check of every project the change reaches, one step per compiler config. */
async function typeFindings(repo: Repo, { roles, projects, given, limit, stack }: TypeRead, ran: Set<string>, progress: Progress): Promise<CheckFinding[]> {
  const { base } = roles;
  // The session's type check is reused only while it reads the stack as it is now.
  const reused = given?.reads(roles, projects) === true ? given : undefined;
  const types = reused ?? new TypeCheck(roles, projects);
  try {
    // A config the stack names and that cannot be read is said, never skipped: nothing was checked with it.
    const unreadable = types.named.filter((config) => types.filesIn(config) === null).map((config) => relative(base, config));
    if (unreadable.length > 0) throw new Error(`${unreadable.join(", ")} cannot be read: fix typeConfig in .zita/stack.json`);
    const found: CheckFinding[] = [];
    for (const config of projectsToCheck(repo, roles, types, stack)) {
      const step = `the type check of ${relative(base, config) || config}`;
      found.push(...(await progress.step(step, async () => configFindings(repo, base, types, config, ran, limit), (each) => each.length)));
    }
    return found;
  } finally {
    if (reused === undefined) types.dispose();
  }
}

/** Whether the type check reads anything: TypeScript, or a project's ready command. */
function typeCheckRuns(checks: CodeChecks): boolean {
  if (checks.types.kind !== "applied") return false;
  return checks.types.typescript.kind === "on" || checks.types.commands.some((command) => command.kind === "ready");
}

/** The phases `runCodeChecks` goes through with `checks`, in order. */
export function codeCheckPhases(checks: CodeChecks): Phase[] {
  return [
    ...(checks.rules.length > 0 ? [PHASES.rules] : []),
    ...(checks.lint.length > 0 ? [PHASES.lint] : []),
    ...(typeCheckRuns(checks) ? [PHASES.types] : []),
  ];
}

/** A source that crashed: a blocking finding per check ID it would have run, saying it did not run. */
function failed(source: CodeSource, ids: readonly string[], error: unknown): CheckFinding[] {
  const reason = error instanceof Error ? error.message : String(error);
  return [...new Set(ids)].map((check) => ({ check, blocking: true, source, message: `${CHECK_FAILED}: ${reason}`, subject: named(CHECK_FAILED) }));
}

/**
 * Runs the rules, lint and type check on the change. `types` is the session's
 * loaded type check, when there is one. `limit` caps the findings per rule
 * and file (per file for the type check); a baseline takes them all.
 */
export async function runCodeChecks(repo: Repo, roles: RoleMap, checks: CodeChecks, types?: TypeCheck, limit = MAX_RULE_FINDINGS, progress: Progress = SILENT): Promise<CheckRun> {
  const ran = new Set<string>();
  const findings: CheckFinding[] = [];
  const guard = async (source: CodeSource, ids: readonly string[], run: () => CheckFinding[] | Promise<CheckFinding[]>) => {
    try {
      findings.push(...(await run()));
    } catch (error) {
      for (const id of ids) ran.add(id);
      findings.push(...failed(source, ids, error));
    }
  };
  // Each a step: one that fails says it did not run, and its findings say so too.
  const count = (found: readonly CheckFinding[]) => found.length;
  if (checks.rules.length > 0) {
    progress.phase?.(PHASES.rules);
    await guard("rule", checks.rules.map((rule) => rule.check.id), () => progress.step("the rules", async () => ruleFindings(repo, roles, checks.rules, ran, limit), count));
  }
  if (checks.lint.length > 0) {
    progress.phase?.(PHASES.lint);
    await guard("lint", checks.lint.map((rule) => rule.check.id), () => progress.step("lint", () => lintFindings(repo, roles, checks, ran, limit), count));
  }
  const unavailable = unavailableLint(repo, roles, checks.lintOff);
  if (checks.types.kind === "applied") {
    const { typescript, commands } = checks.types;
    if (typeCheckRuns(checks)) progress.phase?.(PHASES.types);
    if (typescript.kind === "on")
      await guard("types", [TYPE_CHECK.id], () => typeFindings(repo, { roles, projects: typescript.projects, given: types, limit, stack: checks.stack }, ran, progress));
    // With no project read as TypeScript, the type check says so when the change touched a file it would have read.
    else if (repo.changedFiles.some((file) => file.kind !== "deleted" && isTypeScriptFile(file.path))) unavailable.push({ check: TYPE_CHECK.id, reason: `type check: ${typescript.reason}` });
    // Each command on its own: one that did not run is a blocking finding that says so, and the others still run.
    for (const command of commands)
      if (command.kind === "ready")
        await guard("types", [TYPE_CHECK.id], () =>
          progress.step(`the type command of ${command.project.name}`, () => commandFindings(repo, roles, command, ran, limit, checks.thresholds), count),
        );
    // A project where the type check is off says so when the change would have run its command.
    unavailable.push(...typeCommandsSkipped(commands, repo, roles).map((reason) => ({ check: TYPE_CHECK.id, reason: `type check: ${reason}` })));
  }
  return { ran: [...ran], roleNotMapped: [], unavailable, findings };
}

/** The lint rules that would have read a file the change touched but whose linter is unavailable: said, never silently skipped. */
function unavailableLint(repo: Repo, roles: RoleMap, off: CodeChecks["lintOff"]): { check: string; reason: string }[] {
  const touched = repo.changedFiles.filter((file) => file.kind !== "deleted").map((file) => file.path);
  return off
    .filter(({ rule }) => touched.some((path) => matchingLint(path, [rule], roles, new Set([rule.check.id])).length > 0))
    .map(({ rule, reason }) => ({ check: rule.check.id, reason: `lint ${rule.name}: ${reason}` }));
}
