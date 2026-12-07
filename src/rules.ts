/**
 * The repo's applied rules: pattern rules under `.zita/rules/`, each tied to
 * one zita check ID and scoped by role.
 *
 * zita brings the engine (ast-grep). A rule file holds one rule or several,
 * as YAML documents. A rule names the check ID it enforces, the roles whose
 * files it reads, the pattern it looks for, and examples of code it flags and
 * code it accepts. `loadRules` is the one reader: the per-edit run and the
 * fixture command both go through it. A rule that names no ID, an ID zita
 * does not define, or a pattern the engine cannot compile is refused and
 * reported; the other rules still load.
 */
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { Lang, parse, type NapiConfig, type SgNode } from "@ast-grep/napi";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { findCheck, isCheckId, type CheckDefinition } from "./checks.ts";
import { matchesGlob, normalizeRelative, validRelativeGlob } from "./globs.ts";
import { PYTHON, pythonProblem } from "./python-grammar.ts";
import { isRole, placeOf, unmappedRoles, type Role, type RoleMap } from "./roles.ts";

/** The rule folder's name inside a repo's `.zita/`. */
export const RULES_DIR = "rules";


/** The languages a rule can be written for, and the files each one reads. */
const LANGUAGES = {
  TypeScript: { lang: Lang.TypeScript, extensions: [".ts", ".mts", ".cts"] },
  Tsx: { lang: Lang.Tsx, extensions: [".tsx"] },
  JavaScript: { lang: Lang.JavaScript, extensions: [".js", ".mjs", ".cjs", ".jsx"] },
  Html: { lang: Lang.Html, extensions: [".html", ".htm"] },
  Css: { lang: Lang.Css, extensions: [".css"] },
  Python: { lang: PYTHON, extensions: [".py", ".pyi"] },
} as const;
export type RuleLanguage = keyof typeof LANGUAGES;
/** The grammar the engine parses a file with. */
type Grammar = (typeof LANGUAGES)[RuleLanguage]["lang"];
const LANGUAGE_NAMES = Object.keys(LANGUAGES) as [RuleLanguage, ...RuleLanguage[]];

/** At most this many findings per rule and file revision, changed lines first. */
export const MAX_RULE_FINDINGS = 10;
const MAX_QUOTE = 240;

/** One rule, loaded and checked. */
export interface Rule {
  /** The rule's own name, unique in the repo. */
  id: string;
  /** The zita check this rule enforces. */
  check: CheckDefinition;
  roles: readonly Role[];
  exceptRoles: readonly Role[];
  /** Paths the rule skips although its roles include them, relative to the folder holding `.zita/`. They narrow its roles, never widen them. */
  exceptPaths: readonly string[];
  language: RuleLanguage;
  message: string;
  /** What the engine looks for: `rule`, and `constraints` and `utils` when given. */
  matcher: NapiConfig;
  fixtures: { invalid: readonly string[]; valid: readonly string[] };
  /** The file the rule was read from. */
  file: string;
}

/** A rule zita did not load, and why. */
export interface RefusedRule {
  file: string;
  /** The rule's `id`, when it has one. */
  rule: string | null;
  problem: string;
}

/** Every rule under `.zita/rules/`: the ones that load and the ones refused. */
export interface RuleSet {
  dir: string;
  rules: readonly Rule[];
  refused: readonly RefusedRule[];
}

const RoleSchema = z.custom<Role>((value) => typeof value === "string" && isRole(value), {
  error: (issue) => `${String(issue.input)} is not a zita role`,
});
const Text = z.string().refine((value) => value.trim().length > 0, { message: "must not be empty" });
const Matcher = z.record(z.string(), z.unknown());
const RuleSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: "must be lowercase words joined by hyphens" }),
  check: z.string({ error: (issue) => (issue.input === undefined ? "the rule names no zita check ID" : "must be a zita check ID") }).refine(isCheckId, {
    error: (issue) => `${String(issue.input)} is not a zita check ID`,
  }),
  roles: z.array(RoleSchema).min(1),
  exceptRoles: z.array(RoleSchema).optional(),
  exceptPaths: z
    .array(
      z.string().refine(validRelativeGlob, {
        message: "must be a nonempty POSIX glob relative to the folder holding .zita/, with balanced syntax",
      }),
    )
    .optional(),
  language: z.enum(LANGUAGE_NAMES),
  message: Text,
  rule: Matcher,
  constraints: Matcher.optional(),
  utils: Matcher.optional(),
  fixtures: z.strictObject({
    invalid: z.array(Text).min(1),
    valid: z.array(Text).min(1),
  }),
});

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = [...issue.path, ...(issue.code === "unrecognized_keys" ? [issue.keys.join(", ")] : [])];
      return path.length > 0 ? `${path.join(".")}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

/** Checks that the engine can run `matcher`; returns why not, or `null`. */
function compileProblem(language: RuleLanguage, matcher: NapiConfig): string | null {
  if (language === "Python" && pythonProblem !== null) return pythonProblem;
  try {
    parse(LANGUAGES[language].lang, "").root().findAll(matcher);
    return null;
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return `the pattern does not compile: ${text.split("\n").map((line) => line.replace(/^\s*\|->/, "").trim()).filter(Boolean).join(" ")}`;
  }
}

async function ruleFiles(dir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dir, { recursive: true, encoding: "utf8" });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => [".yml", ".yaml"].includes(extname(entry)))
    .map((entry) => join(dir, entry))
    .toSorted((left, right) => left.localeCompare(right));
}

/** Reads every rule under `<zitaDir>/rules/`. Never throws: a bad rule is refused, with its reason. */
export async function loadRules(zitaDir: string): Promise<RuleSet> {
  const dir = join(zitaDir, RULES_DIR);
  const rules: Rule[] = [];
  const refused: RefusedRule[] = [];
  const seen = new Set<string>();
  for (const file of await ruleFiles(dir)) {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      refused.push({ file, rule: null, problem: `cannot be read (${(error as NodeJS.ErrnoException).code ?? String(error)})` });
      continue;
    }
    for (const document of parseAllDocuments(text)) {
      if (document.errors.length > 0) {
        refused.push({ file, rule: null, problem: `not valid YAML: ${document.errors[0]!.message.split("\n")[0]!}` });
        continue;
      }
      const data: unknown = document.toJS();
      if (data === null || data === undefined) continue;
      const result = readRule(file, data, seen);
      if ("problem" in result) refused.push(result);
      else {
        seen.add(result.id);
        rules.push(result);
      }
    }
  }
  return { dir, rules, refused };
}

/** One YAML document as a rule, or why it is refused. `seen` holds the names already taken. */
function readRule(file: string, data: unknown, seen: ReadonlySet<string>): Rule | RefusedRule {
  const name = typeof data === "object" && data !== null && "id" in data && typeof data.id === "string" ? data.id : null;
  const parsed = RuleSchema.safeParse(data);
  if (!parsed.success) return { file, rule: name, problem: describeIssues(parsed.error) };
  const { id, check, roles, exceptRoles, exceptPaths, language, message, rule, constraints, utils, fixtures } = parsed.data;
  if (seen.has(id)) return { file, rule: id, problem: `another rule is already named ${id}` };
  // SAFETY: the shape of an ast-grep rule is checked by the engine itself, just below.
  const matcher = { rule, ...(constraints === undefined ? {} : { constraints }), ...(utils === undefined ? {} : { utils }) } as NapiConfig;
  const problem = compileProblem(language, matcher);
  if (problem !== null) return { file, rule: id, problem };
  return {
    id,
    check: findCheck(check)!,
    roles,
    exceptRoles: exceptRoles ?? [],
    exceptPaths: exceptPaths ?? [],
    language,
    message: message.trim(),
    matcher,
    fixtures,
    file,
  };
}

/** How a refused rule is named: its file relative to `.zita/rules/`, and its id when it has one. */
export function describeRefusal(set: RuleSet, refusal: RefusedRule): string {
  const where = relative(set.dir, refusal.file);
  return `${refusal.rule === null ? where : `${refusal.rule} (${where})`}: ${refusal.problem}`;
}

/** The one warning shown at session start when rules were refused, or `null`. */
export function rulesWarning(set: RuleSet): string | null {
  if (set.refused.length === 0) return null;
  const count = set.refused.length;
  return [
    `zita: ${String(count)} rule${count === 1 ? "" : "s"} in ${set.dir} refused; ${count === 1 ? "it does" : "they do"} not run:`,
    ...set.refused.map((refusal) => `- ${describeRefusal(set, refusal)}`),
  ].join("\n");
}

/** The grammar a rule written for `language` reads `file` with, or `null` when it does not read that file. */
function grammarFor(language: RuleLanguage, file: string): Grammar | null {
  const extension = extname(file).toLowerCase();
  // A TypeScript rule also reads TSX files, with the TSX grammar.
  if (language === "TypeScript" && extension === ".tsx") return Lang.Tsx;
  return (LANGUAGES[language].extensions as readonly string[]).includes(extension) ? LANGUAGES[language].lang : null;
}

/** Whether no project maps any of the rule's roles: it is off, "role not mapped". */
export function ruleRoleNotMapped(rule: Rule, roles: RoleMap): boolean {
  return unmappedRoles(roles, rule.roles).length === rule.roles.length;
}

/**
 * The rules that run on `file`, a path relative to the role map's base: the
 * rule's ID is applied, the file plays one of its roles and none of its
 * `exceptRoles`, matches none of its `exceptPaths`, and the rule's language
 * reads the file. A file no check reads plays no role, so no rule runs on it.
 */
export function matchingRules(file: string, rules: readonly Rule[], roles: RoleMap, applied: ReadonlySet<string>): Rule[] {
  const normalized = normalizeRelative(file);
  if (normalized === null) return [];
  const plays = placeOf(roles, normalized).roles;
  return rules.filter(
    (rule) =>
      applied.has(rule.check.id) &&
      grammarFor(rule.language, normalized) !== null &&
      rule.roles.some((role) => plays.has(role)) &&
      rule.exceptRoles.every((role) => !plays.has(role)) &&
      rule.exceptPaths.every((pattern) => !matchesGlob(normalized, pattern)),
  );
}

/** One place a rule matched. */
export interface RuleMatch {
  /** 1-based. */
  line: number;
  /** Text from the first line of the match, as it appears on that line. */
  quote: string;
}

function matchOf(node: SgNode, lines: readonly string[]): RuleMatch {
  const { start, end } = node.range();
  const text = lines[start.line] ?? "";
  const stop = end.line === start.line ? end.column : text.length;
  let quote = text.slice(start.column, stop).trim();
  if (quote.length === 0) quote = text.trim();
  return { line: start.line + 1, quote: quote.slice(0, MAX_QUOTE) };
}

/** Every place `rule` matches in `source`, read as `file`, in line order. Empty when the rule does not read that file. */
export function findMatches(rule: Rule, file: string, source: string): RuleMatch[] {
  return matchesIn([rule], file, source).get(rule) ?? [];
}

/**
 * Every place each of `rules` matches in `source`, read as `file`, in line
 * order, by rule in the order given; a rule that does not read that file is
 * left out. The file is parsed once per grammar, whatever the number of rules.
 */
export function matchesIn(rules: readonly Rule[], file: string, source: string): Map<Rule, RuleMatch[]> {
  const lines = source.split("\n");
  const trees = new Map<Grammar, SgNode>();
  const found = new Map<Rule, RuleMatch[]>();
  for (const rule of rules) {
    const grammar = grammarFor(rule.language, file);
    if (grammar === null) continue;
    let root = trees.get(grammar);
    if (root === undefined) {
      root = parse(grammar, source).root();
      trees.set(grammar, root);
    }
    // Two nodes on one line with the same text are one match.
    const seen = new Set<string>();
    const matches = root.findAll(rule.matcher).flatMap((node) => {
      const match = matchOf(node, lines);
      const key = `${String(match.line)}:${match.quote}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [match];
    });
    found.set(rule, matches);
  }
  return found;
}

/** What a rule's finding says: its check ID and name, then the rule's message and the skill that teaches the fix. */
export function ruleFinding(rule: Rule, match: RuleMatch): { line: number; title: string; quote: string; evidence: string } {
  return {
    line: match.line,
    title: `${rule.check.id} ${rule.check.name}`,
    quote: match.quote,
    evidence: `${rule.message} (rule ${rule.id}; the ${rule.check.skill} skill teaches the fix)`,
  };
}

/** A fixture that does not do what it says. */
export interface FixtureFailure {
  rule: Rule;
  /** `invalid`: an example of code to flag that the rule does not flag. `valid`: an example of accepted code that it flags. */
  kind: "invalid" | "valid";
  /** 1-based position in the rule's list. */
  index: number;
  code: string;
}

/** Runs one rule on its own examples. Each `invalid` one must be flagged, each `valid` one must not. */
export function testRule(rule: Rule): FixtureFailure[] {
  const lang = LANGUAGES[rule.language].lang;
  const flags = (code: string) => parse(lang, code).root().findAll(rule.matcher).length > 0;
  return [
    ...rule.fixtures.invalid.flatMap((code, index) => (flags(code) ? [] : [{ rule, kind: "invalid" as const, index: index + 1, code }])),
    ...rule.fixtures.valid.flatMap((code, index) => (flags(code) ? [{ rule, kind: "valid" as const, index: index + 1, code }] : [])),
  ];
}
