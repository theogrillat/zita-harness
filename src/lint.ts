/**
 * The repo's lint mapping: which of the linters' rules enforce which zita
 * check ID, read from `.zita/lint.json`.
 *
 * Two linters read the code: Biome on TypeScript, which zita brings, and
 * ruff on Python, the repo's own, at the command the mapping names. Each runs with
 * exactly the rules mapped here, with the options given here, and nothing
 * from the repo's own lint configuration. Formatting is not a zita check: no
 * formatter runs. `loadLint` is the one reader; a mapping its linter cannot
 * run, or that names no zita ID, is refused and reported, and the others
 * still load. `LintEngine` runs the mapped rules on an edited file: Biome in
 * a worker thread, ruff as a process.
 */
import { readFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { ruleGroup, type EnabledRule, type LintDiagnostic, type LintGroup } from "./biome.ts";
import { findCheck, isCheckId, type CheckDefinition } from "./checks.ts";
import { normalizeRelative } from "./globs.ts";
import type { DiskReads, LintReply, LintRequest, LintWorkerData } from "./lint-worker.ts";
import { isRole, placeOf, readRoleMap, unmappedRoles, type Role, type RoleMap } from "./roles.ts";
import { projectsIn, readStack, type LanguageScope } from "./stack.ts";
import type { Thresholds } from "./thresholds.ts";
import {
  findRuff,
  lintPython,
  ruffCodeProblem,
  ruffRules,
  ruffSettings,
  ruffSettingsProblem,
  type Ruff,
  type RuffRuleStatus,
  type RuffSetting,
} from "./ruff.ts";

export type { LintDiagnostic } from "./biome.ts";
export type { Ruff } from "./ruff.ts";

/** The lint mapping's file name inside a repo's `.zita/`. */
export const LINT_FILE = "lint.json";

/** The linters a mapping can name. */
const LINTERS = ["biome", "ruff"] as const;
type Linter = (typeof LINTERS)[number];

/** The files each linter reads: Biome TypeScript, ruff Python. */
const LINTED_EXTENSIONS: Readonly<Record<Linter, ReadonlySet<string>>> = {
  biome: new Set([".ts", ".tsx", ".mts", ".cts"]),
  ruff: new Set([".py"]),
};

/** What every lint rule has, whatever its linter. */
interface LintScope {
  /** The rule's own name, as the repo wrote it: `noConsole`, or ruff's code, `S113`. */
  name: string;
  /** The zita check this rule enforces. */
  check: CheckDefinition;
  /** The roles whose files the rule reads; `null` for every file that plays a role. */
  roles: readonly Role[] | null;
  exceptRoles: readonly Role[];
  options: Readonly<Record<string, unknown>> | undefined;
}

/** A Biome rule, by its group. */
export interface BiomeLintRule extends LintScope {
  linter: "biome";
  group: LintGroup;
}

/** A ruff rule, by its code, with its options as ruff's own settings. */
export interface RuffLintRule extends LintScope {
  linter: "ruff";
  settings: readonly RuffSetting[];
  /** The role-map projects whose files it reads: the Python ones in `.zita/stack.json`, none without it. */
  projects: ReadonlySet<string>;
}

/** One lint rule the repo maps to a zita check ID. */
export type LintRule = BiomeLintRule | RuffLintRule;

/** A mapping zita did not load, and why. */
export interface RefusedLint {
  /** The lint rule's name as the repo wrote it. */
  rule: string;
  problem: string;
}

/**
 * Whether ruff was looked for, and what was found: it is looked for only when
 * a mapping names it, at the `ruff.command` the file sets. Unavailable (not
 * set, not there, or it cannot list its rules), its rules still load,
 * unchecked, and are off with the reason.
 */
export type RuffLookup = { kind: "not needed" } | { kind: "found"; ruff: Ruff } | { kind: "unavailable"; reason: string };

/** The repo's lint mapping: the rules that load, the ones refused, why the file gave none, and the ruff its ruff rules run on. */
export interface LintSet {
  file: string;
  /** `missing`, or why the file is invalid; with a problem, no lint rule runs. `null` when it was read. */
  problem: string | null;
  rules: readonly LintRule[];
  refused: readonly RefusedLint[];
  ruff: RuffLookup;
  /** Which projects ruff reads, from `.zita/stack.json`; `null` when no mapping names ruff. */
  python: LanguageScope | null;
}

const RoleSchema = z.custom<Role>((value) => typeof value === "string" && isRole(value), {
  error: (issue) => `${String(issue.input)} is not a zita role`,
});
const EntrySchema = z.strictObject({
  linter: z.enum(LINTERS, { error: () => `must be ${LINTERS.join(" or ")}` }).optional(),
  check: z.string({ error: (issue) => (issue.input === undefined ? "the lint rule names no zita check ID" : "must be a zita check ID") }).refine(isCheckId, {
    error: (issue) => `${String(issue.input)} is not a zita check ID`,
  }),
  roles: z.array(RoleSchema).min(1).optional(),
  exceptRoles: z.array(RoleSchema).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});
type Entry = z.infer<typeof EntrySchema>;
const FileSchema = z.strictObject({ rules: z.record(z.string(), z.unknown()), ruff: z.unknown().optional() });
/** Where the repo's ruff is: its command, a path from the repo's folder or a program on `PATH`. */
const RuffConfigSchema = z.strictObject({ command: z.string().min(1, { error: "must name the command" }) });
/** The reason ruff's rules are off when the file does not say where ruff is. */
export const RUFF_NOT_SET = "not set in .zita/: ruff.command in lint.json";
const RULE_NAME = /^[a-z][A-Za-z0-9]*$/;
const RUFF_CODE = /^[A-Z]+[0-9]*$/;

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = [...issue.path, ...(issue.code === "unrecognized_keys" ? [issue.keys.join(", ")] : [])];
      return path.length > 0 ? `${path.join(".")}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

/** A Biome entry as a lint rule, or why it is refused. */
function readBiome(name: string, entry: Entry): BiomeLintRule | RefusedLint {
  if (!RULE_NAME.test(name)) return { rule: name, problem: "not a lint rule name: write the rule's own name, such as noConsole" };
  const group = ruleGroup(name, entry.options);
  if ("problem" in group) return { rule: name, problem: group.problem };
  return { linter: "biome", name, group: group.group, ...scope(entry) };
}

function scope(entry: Entry): Omit<LintScope, "name"> {
  return { check: findCheck(entry.check)!, roles: entry.roles ?? null, exceptRoles: entry.exceptRoles ?? [], options: entry.options };
}

/** What the ruff entries are checked against: the ruff found and its rules, or nothing when it was not. */
type RuffCatalog = { ruff: Ruff; rules: ReadonlyMap<string, RuffRuleStatus> } | null;

/**
 * A ruff entry as a lint rule, or why it is refused. Its code and options are
 * checked by ruff itself when ruff was found. Every ruff rule runs in one
 * ruff, so a setting another loaded rule already gives a different value is
 * refused.
 */
async function readRuff(
  name: string,
  entry: Entry,
  catalog: RuffCatalog,
  taken: ReadonlyMap<string, { value: string; by: string }>,
  root: string,
  projects: ReadonlySet<string>,
): Promise<RuffLintRule | RefusedLint> {
  if (!RUFF_CODE.test(name)) return { rule: name, problem: "not a ruff rule code: write the rule's code, such as S113" };
  const read = ruffSettings(entry.options);
  if ("problem" in read) return { rule: name, problem: read.problem };
  for (const setting of read.settings) {
    const other = taken.get(setting.key);
    if (other !== undefined && other.value !== setting.value)
      return { rule: name, problem: `sets ${setting.key} to ${setting.value}, but ${other.by} sets it to ${other.value}; every ruff rule runs with one value` };
  }
  if (catalog !== null) {
    const problem = ruffCodeProblem(name, catalog.ruff, catalog.rules);
    if (problem !== null) return { rule: name, problem };
    const refused = await ruffSettingsProblem(catalog.ruff, name, read.settings, root);
    if (refused !== null) return { rule: name, problem: `ruff does not take these options for ${name}: ${JSON.stringify(entry.options)}: ${refused}` };
  }
  return { linter: "ruff", name, settings: read.settings, projects, ...scope(entry) };
}

/** Finds the ruff at the command `config` names, and reads its rules, for a mapping that names ruff. */
async function lookUpRuff(config: unknown, root: string, env: NodeJS.ProcessEnv): Promise<{ lookup: RuffLookup; catalog: RuffCatalog }> {
  const off = (reason: string) => ({ lookup: { kind: "unavailable", reason } as const, catalog: null });
  if (config === undefined) return off(RUFF_NOT_SET);
  const parsed = RuffConfigSchema.safeParse(config);
  if (!parsed.success) return off(`ruff in lint.json is invalid: ${describeIssues(parsed.error)}`);
  const ruff = await findRuff(root, parsed.data.command, env);
  if (ruff === null) return off(`ruff not found at ${parsed.data.command}`);
  try {
    return { lookup: { kind: "found", ruff }, catalog: { ruff, rules: await ruffRules(ruff) } };
  } catch (error) {
    return off(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Reads `<zitaDir>/lint.json`. Never throws: a missing or bad file runs no
 * lint, and a bad entry is refused with its reason. When an entry names ruff,
 * ruff is the file's `ruff.command`, a path from `root` (the repo's folder
 * holding `.zita/`, by default the folder holding `zitaDir`) or a program on
 * `env`'s `PATH`. With `askRuff: false`, ruff is not started: its entries
 * are read as written, unchecked by ruff, and the set says ruff is not needed.
 * That is only for listing which checks a run would hold, before it may start
 * a tool (`run-slots.ts`).
 */
export async function loadLint(zitaDir: string, where: { root?: string; env?: NodeJS.ProcessEnv; askRuff?: boolean } = {}): Promise<LintSet> {
  const file = join(zitaDir, LINT_FILE);
  const empty = (problem: string): LintSet => ({ file, problem, rules: [], refused: [], ruff: { kind: "not needed" }, python: null });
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
  const entries = Object.entries(parsed.data.rules).map(([name, raw]) => ({ name, entry: EntrySchema.safeParse(raw) }));
  const root = where.root ?? dirname(zitaDir);
  const namesRuff = entries.some(({ entry }) => entry.success && entry.data.linter === "ruff");
  const { lookup, catalog } = namesRuff && where.askRuff !== false
    ? await lookUpRuff(parsed.data.ruff, root, where.env ?? process.env)
    : { lookup: { kind: "not needed" } as const, catalog: null };
  const python = namesRuff ? projectsIn(await readStack(zitaDir, await readRoleMap(zitaDir)), "python") : null;
  const projects: ReadonlySet<string> = python?.kind === "projects" ? python.names : new Set();
  const rules: LintRule[] = [];
  const refused: RefusedLint[] = [];
  const taken = new Map<string, { value: string; by: string }>();
  for (const { name, entry } of entries) {
    if (!entry.success) {
      refused.push({ rule: name, problem: describeIssues(entry.error) });
      continue;
    }
    const result = entry.data.linter === "ruff" ? await readRuff(name, entry.data, catalog, taken, root, projects) : readBiome(name, entry.data);
    if ("problem" in result) refused.push(result);
    else {
      rules.push(result);
      if (result.linter === "ruff") for (const setting of result.settings) if (!taken.has(setting.key)) taken.set(setting.key, { value: setting.value, by: result.name });
    }
  }
  return { file, problem: null, rules, refused, ruff: lookup, python };
}

/** Why `rule` cannot run here though it loaded: its linter is missing, or no project is in its language. `null` when it can. */
export function lintOff(rule: LintRule, set: LintSet): string | null {
  if (rule.linter !== "ruff") return null;
  if (set.ruff.kind === "unavailable") return set.ruff.reason;
  return set.python?.kind === "off" ? set.python.reason : null;
}

/** The ruff the set's ruff rules run on, or `null` when none was found or none is needed. */
export function ruffOf(set: LintSet): Ruff | null {
  return set.ruff.kind === "found" ? set.ruff.ruff : null;
}

/** The one warning shown at session start when `lint.json` is invalid, refuses rules or names a ruff that is missing, or `null`. */
export function lintWarning(set: LintSet): string | null {
  if (set.problem !== null && set.problem !== "missing") return `zita: ${set.file} is invalid: ${set.problem}. No lint rule runs.`;
  const parts: string[] = [];
  if (set.refused.length > 0) {
    const count = set.refused.length;
    parts.push(
      `zita: ${String(count)} lint rule${count === 1 ? "" : "s"} in ${set.file} refused; ${count === 1 ? "it does" : "they do"} not run:`,
      ...set.refused.map((refusal) => `- ${refusal.rule}: ${refusal.problem}`),
    );
  }
  const off = set.rules.filter((rule) => lintOff(rule, set) !== null);
  const first = off[0];
  if (first !== undefined) {
    const reason = lintOff(first, set) ?? "";
    const what = set.ruff.kind === "unavailable" ? (reason === RUFF_NOT_SET ? "is not set" : "cannot run") : "reads no project";
    parts.push(`zita: ruff ${what} (${reason}): ${off.map((rule) => rule.name).join(", ")} ${off.length === 1 ? "is" : "are"} off.`);
  }
  return parts.length === 0 ? null : parts.join("\n");
}

/** Whether the rule is off, "role not mapped": none of its roles is mapped, or, with no roles named, no role is. */
export function lintRoleNotMapped(rule: LintRule, roles: RoleMap): boolean {
  if (rule.roles === null) return roles.mapped.size === 0;
  return unmappedRoles(roles, rule.roles).length === rule.roles.length;
}

/**
 * The lint rules that run on `file`, a path relative to the role map's base:
 * the file is one the rule's linter reads (TypeScript for Biome, Python for
 * ruff, in a project `.zita/stack.json` says is Python when there is one), the rule's ID is applied, and the file plays one of its roles (any
 * role, when it names none) and none of its `exceptRoles`.
 */
export function matchingLint(file: string, rules: readonly LintRule[], roles: RoleMap, applied: ReadonlySet<string>): LintRule[] {
  const normalized = normalizeRelative(file);
  if (normalized === null) return [];
  const extension = extname(normalized).toLowerCase();
  const place = placeOf(roles, normalized);
  const plays = place.roles;
  if (plays.size === 0) return [];
  return rules.filter(
    (rule) =>
      LINTED_EXTENSIONS[rule.linter].has(extension) &&
      (rule.linter === "biome" || (place.project !== null && rule.projects.has(place.project))) &&
      applied.has(rule.check.id) &&
      (rule.roles === null || rule.roles.some((role) => plays.has(role))) &&
      rule.exceptRoles.every((role) => !plays.has(role)),
  );
}

/** The key the linter names the rule by in its diagnostics: Biome's `group/name`, ruff's code. */
export function lintKey(rule: LintRule): string {
  return rule.linter === "biome" ? `${rule.group}/${rule.name}` : rule.name;
}

/** The rule as the reviewers' prompt names it: its linter, Biome's group, and its options. */
export function lintSource(rule: LintRule): string {
  const options = rule.options === undefined ? "" : `, options ${JSON.stringify(rule.options)}`;
  return rule.linter === "biome" ? `Biome, ${rule.group}${options}` : `ruff${options}`;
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
 * The linters for one session's repo. It runs `rules` (the mapped rules whose
 * ID is applied) and nothing else: Biome's in a worker thread, which reads
 * the repo's source files on the first lint, so nothing runs until a file is
 * edited; ruff's through `ruff`, one process per lint, when it was found.
 */
export class LintEngine {
  private worker: Worker | undefined;
  private nextId = 0;
  private readonly waiting = new Map<number, { resolve: (value: LintDiagnostic[]) => void; reject: (error: Error) => void }>();

  private readonly root: string;
  private readonly biome: readonly BiomeLintRule[];
  private readonly python: { ruff: Ruff; codes: string[]; settings: RuffSetting[] } | null;
  /** The repo's thresholds, whose `lint-command-seconds-max` limits each run of its linter; null for no limit, as per edit. */
  private readonly thresholds: Thresholds | null;
  private readonly reads: DiskReads;

  /** `reads` is `once` for an engine that serves one run at a gate, and disposed after it. */
  constructor(root: string, rules: readonly LintRule[], ruff: Ruff | null = null, thresholds: Thresholds | null = null, reads: DiskReads = "before each lint") {
    this.root = root;
    this.thresholds = thresholds;
    this.reads = reads;
    this.biome = rules.filter((rule) => rule.linter === "biome");
    const ruffRules = rules.filter((rule) => rule.linter === "ruff");
    // The reader refuses a setting two rules give different values, so each key is passed once.
    const settings = new Map(ruffRules.flatMap((rule) => rule.settings).map((setting) => [setting.key, setting]));
    this.python =
      ruff === null || ruffRules.length === 0 ? null : { ruff, codes: [...new Set(ruffRules.map((rule) => rule.name))], settings: [...settings.values()] };
  }

  private start(): Worker {
    if (this.worker !== undefined) return this.worker;
    const data: LintWorkerData = {
      root: this.root,
      rules: this.biome.map((rule): EnabledRule => ({ group: rule.group, name: rule.name, options: rule.options })),
      reads: this.reads,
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

  /** The diagnostics of every running rule for `path` (absolute, real), whose content is `source`: ruff's on Python, Biome's on the rest. */
  lint(path: string, source: string): Promise<LintDiagnostic[]> {
    if (LINTED_EXTENSIONS.ruff.has(extname(path).toLowerCase())) {
      const python = this.python;
      return python === null ? Promise.resolve([]) : lintPython(python.ruff, python.codes, python.settings, path, source, this.root, this.thresholds);
    }
    if (this.biome.length === 0) return Promise.resolve([]);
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
