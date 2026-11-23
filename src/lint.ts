/**
 * The repo's lint mapping: which of the linter's rules enforce which zita
 * check ID, read from `.zita/lint.json`.
 *
 * zita brings the linter (Biome) and runs it with exactly the rules mapped
 * here, each at `error`, with the options given here, and nothing from the
 * repo's own lint configuration. Formatting is not a zita check: the
 * formatter never runs. `loadLint` is the one reader; a mapping Biome cannot
 * run, or that names no zita ID, is refused and reported, and the others
 * still load. `LintEngine` runs the mapped rules on an edited file in a
 * worker thread.
 */
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { ruleGroup, type EnabledRule, type LintDiagnostic, type LintGroup } from "./biome.ts";
import { findCheck, isCheckId, type CheckDefinition } from "./checks.ts";
import { normalizeRelative } from "./globs.ts";
import type { LintReply, LintRequest, LintWorkerData } from "./lint-worker.ts";
import { isRole, placeOf, unmappedRoles, type Role, type RoleMap } from "./roles.ts";

export type { LintDiagnostic } from "./biome.ts";

/** The lint mapping's file name inside a repo's `.zita/`. */
export const LINT_FILE = "lint.json";

/** The files lint reads: TypeScript only. */
const LINTED_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);

/** One lint rule the repo maps to a zita check ID. */
export interface LintRule {
  /** Biome's name for the rule, as the repo wrote it: `noConsole`. */
  name: string;
  group: LintGroup;
  /** The zita check this rule enforces. */
  check: CheckDefinition;
  /** The roles whose files the rule reads; `null` for every file that plays a role. */
  roles: readonly Role[] | null;
  exceptRoles: readonly Role[];
  options: Readonly<Record<string, unknown>> | undefined;
}

/** A mapping zita did not load, and why. */
export interface RefusedLint {
  /** The lint rule's name as the repo wrote it. */
  rule: string;
  problem: string;
}

/** The repo's lint mapping: the rules that load, the ones refused, and why the file gave none. */
export interface LintSet {
  file: string;
  /** `missing`, or why the file is invalid; with a problem, no lint rule runs. `null` when it was read. */
  problem: string | null;
  rules: readonly LintRule[];
  refused: readonly RefusedLint[];
}

const RoleSchema = z.custom<Role>((value) => typeof value === "string" && isRole(value), {
  error: (issue) => `${String(issue.input)} is not a zita role`,
});
const EntrySchema = z.strictObject({
  check: z.string({ error: (issue) => (issue.input === undefined ? "the lint rule names no zita check ID" : "must be a zita check ID") }).refine(isCheckId, {
    error: (issue) => `${String(issue.input)} is not a zita check ID`,
  }),
  roles: z.array(RoleSchema).min(1).optional(),
  exceptRoles: z.array(RoleSchema).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});
const FileSchema = z.strictObject({ rules: z.record(z.string(), z.unknown()) });
const RULE_NAME = /^[a-z][A-Za-z0-9]*$/;

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = [...issue.path, ...(issue.code === "unrecognized_keys" ? [issue.keys.join(", ")] : [])];
      return path.length > 0 ? `${path.join(".")}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

/** One entry of `rules` as a lint rule, or why it is refused. */
function readEntry(name: string, data: unknown): LintRule | RefusedLint {
  if (!RULE_NAME.test(name)) return { rule: name, problem: "not a lint rule name: write the rule's own name, such as noConsole" };
  const parsed = EntrySchema.safeParse(data);
  if (!parsed.success) return { rule: name, problem: describeIssues(parsed.error) };
  const { check, roles, exceptRoles, options } = parsed.data;
  const group = ruleGroup(name, options);
  if ("problem" in group) return { rule: name, problem: group.problem };
  return { name, group: group.group, check: findCheck(check)!, roles: roles ?? null, exceptRoles: exceptRoles ?? [], options };
}

/** Reads `<zitaDir>/lint.json`. Never throws: a missing or bad file runs no lint, and a bad entry is refused with its reason. */
export async function loadLint(zitaDir: string): Promise<LintSet> {
  const file = join(zitaDir, LINT_FILE);
  const empty = (problem: string): LintSet => ({ file, problem, rules: [], refused: [] });
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return empty(code === "ENOENT" ? "missing" : `cannot be read (${code ?? String(error)})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return empty(`not valid JSON: ${(error as Error).message}`);
  }
  const parsed = FileSchema.safeParse(data);
  if (!parsed.success) return empty(describeIssues(parsed.error));
  const rules: LintRule[] = [];
  const refused: RefusedLint[] = [];
  for (const [name, entry] of Object.entries(parsed.data.rules)) {
    const result = readEntry(name, entry);
    if ("problem" in result) refused.push(result);
    else rules.push(result);
  }
  return { file, problem: null, rules, refused };
}

/** The one warning shown at session start when `lint.json` is invalid or refuses rules, or `null`. */
export function lintWarning(set: LintSet): string | null {
  if (set.problem !== null && set.problem !== "missing") return `zita: ${set.file} is invalid: ${set.problem}. No lint rule runs.`;
  if (set.refused.length === 0) return null;
  const count = set.refused.length;
  return [
    `zita: ${String(count)} lint rule${count === 1 ? "" : "s"} in ${set.file} refused; ${count === 1 ? "it does" : "they do"} not run:`,
    ...set.refused.map((refusal) => `- ${refusal.rule}: ${refusal.problem}`),
  ].join("\n");
}

/** Whether the rule is off, "role not mapped": none of its roles is mapped, or, with no roles named, no role is. */
export function lintRoleNotMapped(rule: LintRule, roles: RoleMap): boolean {
  if (rule.roles === null) return roles.mapped.size === 0;
  return unmappedRoles(roles, rule.roles).length === rule.roles.length;
}

/**
 * The lint rules that run on `file`, a path relative to the role map's base:
 * the file is TypeScript, the rule's ID is applied, and the file plays one of
 * its roles (any role, when it names none) and none of its `exceptRoles`.
 */
export function matchingLint(file: string, rules: readonly LintRule[], roles: RoleMap, applied: ReadonlySet<string>): LintRule[] {
  const normalized = normalizeRelative(file);
  if (normalized === null || !LINTED_EXTENSIONS.has(extname(normalized).toLowerCase())) return [];
  const plays = placeOf(roles, normalized).roles;
  if (plays.size === 0) return [];
  return rules.filter(
    (rule) =>
      applied.has(rule.check.id) &&
      (rule.roles === null || rule.roles.some((role) => plays.has(role))) &&
      rule.exceptRoles.every((role) => !plays.has(role)),
  );
}

/** The key Biome names the rule by in its diagnostics: `group/name`. */
export function lintKey(rule: LintRule): string {
  return `${rule.group}/${rule.name}`;
}

/** What a lint finding says: its check ID and name, then the linter's message and the skill that teaches the fix. */
export function lintFinding(rule: LintRule, diagnostic: LintDiagnostic): { line: number; title: string; quote: string; evidence: string } {
  return {
    line: diagnostic.line,
    title: `${rule.check.id} ${rule.check.name}`,
    quote: diagnostic.quote,
    evidence: `${diagnostic.message} (lint rule ${rule.name}; the ${rule.check.skill} skill teaches the fix)`,
  };
}

/** Where the worker's code is: next to this file, as TypeScript under the tests and as JavaScript once built. */
function workerUrl(): URL {
  return new URL(import.meta.url.endsWith(".ts") ? "./lint-worker.ts" : "./lint-worker.js", import.meta.url);
}

/**
 * The linter for one session's repo, in a worker thread. It runs `rules` (the
 * mapped rules whose ID is applied) and nothing else. The worker reads the
 * repo's source files on the first lint, so nothing runs until a file is
 * edited.
 */
export class LintEngine {
  private worker: Worker | undefined;
  private nextId = 0;
  private readonly waiting = new Map<number, { resolve: (value: LintDiagnostic[]) => void; reject: (error: Error) => void }>();

  private readonly root: string;
  private readonly rules: readonly LintRule[];

  constructor(root: string, rules: readonly LintRule[]) {
    this.root = root;
    this.rules = rules;
  }

  private start(): Worker {
    if (this.worker !== undefined) return this.worker;
    const data: LintWorkerData = {
      root: this.root,
      rules: this.rules.map((rule): EnabledRule => ({ group: rule.group, name: rule.name, options: rule.options })),
    };
    const worker = new Worker(workerUrl(), { workerData: data });
    worker.unref();
    worker.on("message", (reply: LintReply) => {
      const waiter = this.waiting.get(reply.id);
      if (waiter === undefined) return;
      this.waiting.delete(reply.id);
      if ("error" in reply) waiter.reject(new Error(`lint failed: ${reply.error}`));
      else waiter.resolve(reply.diagnostics);
    });
    const fail = (error: Error) => {
      for (const waiter of this.waiting.values()) waiter.reject(error);
      this.waiting.clear();
      if (this.worker === worker) this.worker = undefined;
    };
    worker.on("error", fail);
    worker.on("exit", (code) => fail(new Error(`the lint worker stopped (exit code ${String(code)})`)));
    this.worker = worker;
    return worker;
  }

  /** The diagnostics of every running rule for `path` (absolute, real), whose content is `source`. */
  lint(path: string, source: string): Promise<LintDiagnostic[]> {
    if (this.rules.length === 0) return Promise.resolve([]);
    const worker = this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      const request: LintRequest = { id, path, source };
      worker.postMessage(request);
    });
  }

  /** Stops the worker. Lints still waiting fail. */
  async dispose(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    await worker?.terminate();
  }
}
