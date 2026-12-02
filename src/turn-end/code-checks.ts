/**
 * The per-edit checks, run again at the gates: the repo's rules, its mapped
 * lint rules and the type check, on what the change touched.
 *
 * The per-edit run only sees pi's write and edit tools. A formatter, a
 * script, a file move or a commit by hand never passes through it, so each
 * gate (turn end, commit, push) runs these again on the change itself, with
 * the same rule reader and lint mapping. Rules and lint read the files the
 * change touched. The type check reads the whole project of each changed
 * file, and every project when the change touches a shared package, a
 * compiler config or a lockfile. The LLM reviewers never run here.
 */
import { basename, dirname, join, relative } from "node:path";
import { flaggedCode, named, type CheckFinding, type CodeSource } from "./findings.ts";
import type { Repo } from "./repo.ts";
import { CHECK_FAILED, type CheckRun } from "./run.ts";
import { blocks } from "../blocking.ts";
import { lintKey, LintEngine, lintOff, lintRoleNotMapped, loadLint, matchingLint, ruffOf, type LintRule, type Ruff } from "../lint.ts";
import { findMatches, loadRules, matchingRules, MAX_RULE_FINDINGS, ruleRoleNotMapped, type Rule } from "../rules.ts";
import type { RoleMap } from "../roles.ts";
import { TYPE_CHECK, TypeCheck } from "../type-check.ts";

/** What runs again at a gate: the applied rules and lint rules whose roles are mapped and linter found, and whether BLD-1 is applied. */
export interface CodeChecks {
  rules: readonly Rule[];
  lint: readonly LintRule[];
  /** The repo's ruff, for the ruff rules in `lint`; `null` when no mapping names ruff or it is unavailable. */
  ruff: Ruff | null;
  /** The applied lint rules whose roles are mapped but whose linter is unavailable, with why. */
  lintOff: readonly { rule: LintRule; reason: string }[];
  types: boolean;
}

/** Reads the repo's rules and lint mapping through the per-edit readers, keeping what may run. */
export async function loadCodeChecks(zitaDir: string, roles: RoleMap, applied: ReadonlySet<string>): Promise<CodeChecks> {
  const [ruleSet, lintSet] = await Promise.all([loadRules(zitaDir), loadLint(zitaDir)]);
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
    types: applied.has(TYPE_CHECK.id),
  };
}

/** The check IDs the rules, lint and type check may report under, a lint rule whose linter is unavailable included: it reports that it did not run. */
export function codeCheckIds(checks: CodeChecks): string[] {
  const lint = [...checks.lint, ...checks.lintOff.map(({ rule }) => rule)];
  return [...new Set([...checks.rules, ...lint].map((rule) => rule.check.id)), ...(checks.types ? [TYPE_CHECK.id] : [])];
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

async function lintFindings(repo: Repo, roles: RoleMap, { lint: rules, ruff }: CodeChecks, ran: Set<string>, limit: number): Promise<CheckFinding[]> {
  const applied = new Set(rules.map((rule) => rule.check.id));
  const files = touchedFiles(repo)
    .map((file) => ({ ...file, rules: matchingLint(file.path, rules, roles, applied) }))
    .filter((file) => file.rules.length > 0);
  if (files.length === 0) return [];
  const engine = new LintEngine(roles.base, rules, ruff);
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

const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]);
const COMPILER_CONFIG = /^(tsconfig.*|jsconfig)\.json$/;
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

/** The folders of the repo's packages that another of its packages depends on, relative to the base. */
function sharedPackages(repo: Repo): string[] {
  const packages = repo.files
    .filter((path) => basename(path) === "package.json")
    .flatMap((path) => {
      try {
        const data = JSON.parse(repo.read(path) ?? "") as Record<string, unknown>;
        const depends = DEPENDENCY_FIELDS.flatMap((field) => Object.keys((data[field] as Record<string, unknown> | undefined) ?? {}));
        return [{ dir: dirname(path), name: typeof data["name"] === "string" ? data["name"] : null, depends }];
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
 * every project when the change touches a lockfile, a compiler config, a
 * package another one depends on, or a project another references.
 */
function projectsToCheck(repo: Repo, base: string, types: TypeCheck): string[] {
  const all = types.withReferences(repo.files.filter((path) => basename(path) === "tsconfig.json").map((path) => join(base, path)));
  const shared = sharedPackages(repo);
  const changed = repo.changedFiles.map((file) => file.path);
  const own = new Set(changed.flatMap((path) => types.projectOf(join(base, path)) ?? []));
  const everything =
    changed.some((path) => LOCKFILES.has(basename(path)) || COMPILER_CONFIG.test(basename(path)) || shared.some((dir) => within(path, dir))) ||
    [...own].some((config) => types.referencedBy(config, all).length > 0);
  return everything ? [...new Set([...all, ...own])] : [...own];
}

function typeFindings(repo: Repo, base: string, given: TypeCheck | undefined, ran: Set<string>, limit: number): CheckFinding[] {
  const types = given ?? new TypeCheck(base);
  try {
    const added = (path: string) => new Set(repo.addedLines.filter((line) => line.path === path).map((line) => line.line));
    return projectsToCheck(repo, base, types).flatMap((config) => {
      const result = types.checkProject(config);
      if (result === null) return [];
      ran.add(TYPE_CHECK.id);
      const where = `TypeScript ${result.project.typescript.version}, ${relative(base, config) || config}`;
      return result.files.flatMap(({ file, errors }) => {
        const path = relative(base, file);
        return changedFirst(errors, added(path), limit).map((error) =>
          finding(
            "types",
            TYPE_CHECK.id,
            "type check",
            path,
            error,
            `${TYPE_CHECK.name}: ${error.code} ${error.message.replaceAll("\n", " ")} (${where})`,
            `${TYPE_CHECK.skill} › Fixing, not passing`,
          ),
        );
      });
    });
  } finally {
    if (given === undefined) types.dispose();
  }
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
export async function runCodeChecks(repo: Repo, roles: RoleMap, checks: CodeChecks, types?: TypeCheck, limit = MAX_RULE_FINDINGS): Promise<CheckRun> {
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
  if (checks.rules.length > 0) await guard("rule", checks.rules.map((rule) => rule.check.id), () => ruleFindings(repo, roles, checks.rules, ran, limit));
  if (checks.lint.length > 0) await guard("lint", checks.lint.map((rule) => rule.check.id), () => lintFindings(repo, roles, checks, ran, limit));
  if (checks.types) await guard("types", [TYPE_CHECK.id], () => typeFindings(repo, roles.base, types, ran, limit));
  return { ran: [...ran], roleNotMapped: [], unavailable: unavailableLint(repo, roles, checks.lintOff), findings };
}

/** The lint rules that would have read a file the change touched but whose linter is unavailable: said, never silently skipped. */
function unavailableLint(repo: Repo, roles: RoleMap, off: CodeChecks["lintOff"]): { check: string; reason: string }[] {
  const touched = repo.changedFiles.filter((file) => file.kind !== "deleted").map((file) => file.path);
  return off
    .filter(({ rule }) => touched.some((path) => matchingLint(path, [rule], roles, new Set([rule.check.id])).length > 0))
    .map(({ rule, reason }) => ({ check: rule.check.id, reason: `lint ${rule.name}: ${reason}` }));
}
